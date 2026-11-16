// Agent Monitor server: receives raw agent events, standardizes them, stores them,
// and pushes them live to the dashboard over Server-Sent Events (SSE).
// The server itself uses only Node's built-in modules; the React dashboard is built
// with Vite (`npm run build`) into web/dist, which is served from here.
require("./env"); // load .env before anything reads process.env
const http = require("http");
const fs = require("fs");
const path = require("path");
const store = require("./store");
const auth = require("./auth");
const { normalizeClaudeCode } = require("./adapters/claude-code");
const { normalizeCodex } = require("./adapters/codex");

const PORT = Number(process.env.PORT) || 4000;
const WEB_DIR = path.join(__dirname, "..", "web", "dist");
const clients = new Map(); // open SSE connection -> id of the user watching it

const adapters = {
  "claude-code": (body) => normalizeClaudeCode(body),
  codex: (body) => normalizeCodex(body.event || body, body.sessionId),
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  try {
    // POST /events/:agent  ← hooks and runners send raw payloads here
    const match = url.pathname.match(/^\/events\/([\w-]+)$/);
    if (req.method === "POST" && match) {
      const agent = match[1];
      const adapter = adapters[agent];
      if (!adapter) return send(res, 404, { error: `Unknown agent "${agent}"` });

      // The agent token says which account this session belongs to.
      const owner = await auth.userFromHookToken(req);
      if (!owner) {
        return send(res, 401, { error: "Missing or unknown agent token. Copy yours from Settings -> Connect agents." });
      }

      const body = await readJson(req);
      store.saveRaw(agent, body);
      const event = adapter(body);
      if (event) {
        event.userId = owner.id;
        // Show it live even if saving fails, but report the save error clearly
        broadcast(event, owner.id);
        console.log(`[${agent}] ${owner.email} ${event.type.padEnd(13)} ${event.summary}`);
        try {
          await store.add(event);
        } catch (err) {
          console.error(`  ✗ not saved: ${err.message}`);
        }
      }
      return send(res, 200, { ok: true, id: event?.id ?? null });
    }

    // ---------- Accounts ----------
    if (url.pathname.startsWith("/api/auth/")) {
      const action = url.pathname.slice("/api/auth/".length);
      if (req.method === "POST" && (action === "signup" || action === "login")) {
        const { status, data } = await auth[action](await readJson(req), res);
        return send(res, status, data);
      }
      if (req.method === "POST" && action === "logout") {
        auth.clearSessionCookie(res);
        return send(res, 200, { ok: true });
      }
      if (req.method === "GET" && action === "me") {
        const user = await auth.currentUser(req);
        return user ? send(res, 200, user) : send(res, 401, { error: "Not logged in" });
      }
      // GET shows this account's agent token; POST replaces it (the old one stops working).
      if (action === "token" && (req.method === "GET" || req.method === "POST")) {
        const user = await auth.currentUser(req);
        if (!user) return send(res, 401, { error: "Not logged in" });
        return send(res, 200, { token: await auth.hookToken(user.id, { regenerate: req.method === "POST" }) });
      }
      return send(res, 404, { error: "Not found" });
    }

    // Everything the dashboard reads or changes needs a logged-in user, and only
    // touches that user's own sessions and events.
    let user = null;
    if (url.pathname.startsWith("/api/") || url.pathname === "/stream") {
      user = await auth.currentUser(req);
      if (!user) return send(res, 401, { error: "Not logged in" });
    }

    // GET /api/events  ← dashboard loads history on page open
    if (req.method === "GET" && url.pathname === "/api/events") {
      return send(res, 200, await store.list(user.id));
    }

    // DELETE /api/events  ← clear the feed between test runs
    if (req.method === "DELETE" && url.pathname === "/api/events") {
      await store.clear(user.id);
      broadcast({ type: "__cleared" }, user.id);
      return send(res, 200, { ok: true });
    }

    // DELETE /api/sessions/:agent/:sessionId  ← delete one session and all its events
    const sessionMatch = url.pathname.match(/^\/api\/sessions\/([\w-]+)\/([^/]+)$/);
    if (req.method === "DELETE" && sessionMatch) {
      const agent = sessionMatch[1];
      const sessionId = decodeURIComponent(sessionMatch[2]);
      const removed = await store.removeSession(user.id, agent, sessionId);
      if (!removed) return send(res, 404, { error: "Session not found" });
      broadcast({ type: "__session_deleted", agent, sessionId }, user.id);
      return send(res, 200, { ok: true, removed });
    }

    // GET /stream  ← live updates (Server-Sent Events)
    if (req.method === "GET" && url.pathname === "/stream") {
      res.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
      });
      res.write(": connected\n\n");
      clients.set(res, user.id);
      req.on("close", () => clients.delete(res));
      return;
    }

    // Anything else: serve the built React dashboard from web/dist
    if (req.method === "GET") return serveStatic(url.pathname, res);

    send(res, 405, { error: "Method not allowed" });
  } catch (err) {
    console.error(err);
    send(res, 400, { error: err.message });
  }
});

// Sends a live update to one user's open dashboards only.
function broadcast(event, userId) {
  const data = `data: ${JSON.stringify(event)}\n\n`;
  for (const [client, owner] of clients) if (owner === userId) client.write(data);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 10 * 1024 * 1024) reject(new Error("Payload too large"));
    });
    req.on("end", () => {
      try { resolve(body ? JSON.parse(body) : {}); }
      catch { reject(new Error("Body is not valid JSON")); }
    });
    req.on("error", reject);
  });
}

function send(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
}

const MIME = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css",
  ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".json": "application/json",
};

function serveStatic(pathname, res) {
  if (!fs.existsSync(path.join(WEB_DIR, "index.html"))) {
    res.writeHead(503, { "Content-Type": "text/plain" });
    return res.end("Dashboard not built yet. Run `npm install` then `npm run build`, or use `npm run dev:web` for development.");
  }
  const file = path.normalize(path.join(WEB_DIR, pathname === "/" ? "index.html" : pathname));
  if (!file.startsWith(WEB_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    return send(res, 404, { error: "Not found" });
  }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
}

// Keep SSE connections alive through proxies
setInterval(() => clients.forEach((_, c) => c.write(": ping\n\n")), 25000);

server.listen(PORT, () => {
  console.log(`Agent Monitor running → http://localhost:${PORT}`);
  console.log(`  Storing events in ${store.name}`);
  console.log(`  Claude Code hooks POST to /events/claude-code`);
  console.log(`  Codex runner POSTs to    /events/codex`);
  console.log(`  Both need an agent token: Settings -> Connect agents`);
});
