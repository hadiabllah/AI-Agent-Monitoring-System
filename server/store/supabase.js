// Supabase event store.
// Talks to Supabase's REST API (PostgREST) with plain fetch, so no extra
// package is needed. Uses the service_role key, which is only ever used here on
// the server — never send it to the browser.
const fileStore = require("./file"); // raw payloads are still kept locally for the report

// Accept the URL with or without a trailing "/rest/v1" (the dashboard shows both forms).
const URL_BASE = process.env.SUPABASE_URL?.trim().replace(/\/+$/, "").replace(/\/rest\/v1$/, "");
const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const knownSessions = new Set();

async function rest(path, { method = "GET", body, prefer } = {}) {
  const res = await fetch(`${URL_BASE}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: KEY,
      Authorization: `Bearer ${KEY}`,
      "Content-Type": "application/json",
      ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Supabase ${method} ${path.split("?")[0]} failed (${res.status}): ${detail}`);
  }
  return res.status === 204 ? null : res.json().catch(() => null);
}

// events.session_id references sessions.id, so make sure the session row exists first.
async function ensureSession(event) {
  const key = `${event.userId}:${event.agent}:${event.sessionId}`;
  if (knownSessions.has(key)) return;
  await rest("sessions?on_conflict=id", {
    method: "POST",
    prefer: "resolution=ignore-duplicates,return=minimal",
    body: { id: event.sessionId, agent: event.agent, user_id: event.userId, project_path: event.cwd, started_at: event.timestamp },
  });
  knownSessions.add(key);
}

async function add(event) {
  await ensureSession(event);
  await rest("events", {
    method: "POST",
    prefer: "return=minimal",
    body: {
      id: event.id,
      session_id: event.sessionId,
      user_id: event.userId,
      agent: event.agent,
      type: event.type,
      status: event.status,
      summary: event.summary,
      raw: event.raw,
      created_at: event.timestamp,
    },
  });
  if (event.type === "task_done" || event.type === "session_end") {
    await rest(`sessions?id=eq.${encodeURIComponent(event.sessionId)}`, {
      method: "PATCH",
      prefer: "return=minimal",
      body: { ended_at: event.timestamp },
    });
  }
}

// One user's most recent events.
async function list(userId, { limit = 500 } = {}) {
  // raw is left out: it can be large and the dashboard doesn't need it
  const rows = await rest(
    `events?select=id,session_id,agent,type,status,summary,created_at,sessions(project_path)` +
      `&user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=${limit}`
  );
  return rows.reverse().map((r) => ({
    id: r.id,
    agent: r.agent,
    sessionId: r.session_id,
    timestamp: r.created_at,
    type: r.type,
    status: r.status,
    summary: r.summary,
    cwd: r.sessions?.project_path ?? null,
  }));
}

// Deletes all of one user's sessions and events.
async function clear(userId) {
  const u = encodeURIComponent(userId);
  await rest(`events?user_id=eq.${u}`, { method: "DELETE", prefer: "return=minimal" });
  await rest(`sessions?user_id=eq.${u}`, { method: "DELETE", prefer: "return=minimal" });
  for (const key of knownSessions) if (key.startsWith(`${userId}:`)) knownSessions.delete(key);
}

// Deletes one of the user's sessions; its events go with it through ON DELETE CASCADE.
async function removeSession(userId, agent, sessionId) {
  const rows = await rest(
    `sessions?id=eq.${encodeURIComponent(sessionId)}&agent=eq.${encodeURIComponent(agent)}&user_id=eq.${encodeURIComponent(userId)}`,
    { method: "DELETE", prefer: "return=representation" }
  );
  knownSessions.delete(`${userId}:${agent}:${sessionId}`);
  return rows?.length ?? 0;
}

// ---------- Users (app_users table) ----------
const toUser = (r) =>
  r && { id: r.id, name: r.name, email: r.email, passwordHash: r.password_hash, hookToken: r.hook_token, createdAt: r.created_at };

async function findUserByEmail(email) {
  const rows = await rest(`app_users?email=eq.${encodeURIComponent(email)}&limit=1`);
  return toUser(rows?.[0]) || null;
}

async function findUserById(id) {
  const rows = await rest(`app_users?id=eq.${encodeURIComponent(id)}&limit=1`);
  return toUser(rows?.[0]) || null;
}

async function findUserByHookToken(token) {
  const rows = await rest(`app_users?hook_token=eq.${encodeURIComponent(token)}&limit=1`);
  return toUser(rows?.[0]) || null;
}

async function createUser(user) {
  await rest("app_users", {
    method: "POST",
    prefer: "return=minimal",
    body: {
      id: user.id, name: user.name, email: user.email,
      password_hash: user.passwordHash, hook_token: user.hookToken, created_at: user.createdAt,
    },
  });
  return user;
}

async function setHookToken(userId, token) {
  await rest(`app_users?id=eq.${encodeURIComponent(userId)}`, {
    method: "PATCH",
    prefer: "return=minimal",
    body: { hook_token: token },
  });
}

module.exports = {
  name: `Supabase (${URL_BASE})`,
  add, saveRaw: fileStore.saveRaw, list, clear, removeSession,
  findUserByEmail, findUserById, findUserByHookToken, createUser, setHookToken,
};
