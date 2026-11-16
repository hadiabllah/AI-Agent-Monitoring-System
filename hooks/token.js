// Finds this machine's Agent Monitor token, which tells the server whose account the
// agent's sessions belong to. Checked in order:
//   1. the AGENT_MONITOR_TOKEN environment variable
//   2. ~/.agent-monitor/config.json, written by `npm run connect -- <token>`
// The token lives in your home folder, not in the project, so it never gets committed.
const fs = require("fs");
const os = require("os");
const path = require("path");

const CONFIG_FILE = path.join(os.homedir(), ".agent-monitor", "config.json");

function readToken() {
  if (process.env.AGENT_MONITOR_TOKEN) return process.env.AGENT_MONITOR_TOKEN.trim();
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8")).token || null;
  } catch {
    return null;
  }
}

function saveToken(token) {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true });
  fs.writeFileSync(CONFIG_FILE, JSON.stringify({ token }, null, 2) + "\n", { mode: 0o600 });
}

// Headers for posting an event, with the token when there is one.
function authHeaders() {
  const token = readToken();
  return {
    "Content-Type": "application/json",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

module.exports = { CONFIG_FILE, readToken, saveToken, authHeaders };
