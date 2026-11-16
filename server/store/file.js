// Simple event store: keeps events in memory and appends them to data/events.jsonl.
// Swap this file for a Supabase version later (see supabase/schema.sql); the rest of
// the server only calls add() and list().
const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "..", "data");
const EVENTS_FILE = path.join(DATA_DIR, "events.jsonl");
const RAW_DIR = path.join(DATA_DIR, "raw");

fs.mkdirSync(RAW_DIR, { recursive: true });

const events = loadExisting();

function loadExisting() {
  if (!fs.existsSync(EVENTS_FILE)) return [];
  return fs
    .readFileSync(EVENTS_FILE, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    })
    .filter(Boolean);
}

function add(event) {
  events.push(event);
  fs.appendFileSync(EVENTS_FILE, JSON.stringify(event) + "\n");
}

// Keep every raw payload exactly as received, one file per agent: useful for
// improving the adapters and as evidence for the FYP report.
function saveRaw(agent, raw) {
  fs.appendFileSync(path.join(RAW_DIR, `${agent}.jsonl`), JSON.stringify(raw) + "\n");
}

// One user's most recent events.
function list(userId, { limit = 500 } = {}) {
  return events.filter((e) => e.userId === userId).slice(-limit);
}

// Keeps only the events for which keep(e) is true; returns how many were removed.
function rewrite(keep) {
  const kept = events.filter(keep);
  const removed = events.length - kept.length;
  if (!removed) return 0;
  events.length = 0;
  events.push(...kept);
  const tmp = `${EVENTS_FILE}.tmp`;
  fs.writeFileSync(tmp, kept.map((e) => JSON.stringify(e) + "\n").join(""));
  fs.renameSync(tmp, EVENTS_FILE);
  return removed;
}

// Deletes all of one user's events.
function clear(userId) {
  rewrite((e) => e.userId !== userId);
}

// Removes every event of one of the user's sessions. Returns how many were removed.
function removeSession(userId, agent, sessionId) {
  return rewrite((e) => !(e.userId === userId && e.agent === agent && e.sessionId === sessionId));
}

// ---------- Users (data/users.json) ----------
const USERS_FILE = path.join(DATA_DIR, "users.json");
const users = fs.existsSync(USERS_FILE) ? JSON.parse(fs.readFileSync(USERS_FILE, "utf8")) : [];

function findUserByEmail(email) {
  return users.find((u) => u.email === email) || null;
}

function findUserById(id) {
  return users.find((u) => u.id === id) || null;
}

function findUserByHookToken(token) {
  return users.find((u) => u.hookToken === token) || null;
}

function saveUsers() {
  const tmp = `${USERS_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(users, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, USERS_FILE);
}

function createUser(user) {
  users.push(user);
  saveUsers();
  return user;
}

function setHookToken(userId, token) {
  const user = findUserById(userId);
  if (user) user.hookToken = token;
  saveUsers();
}

module.exports = {
  name: "local files (data/events.jsonl)",
  add, saveRaw, list, clear, removeSession,
  findUserByEmail, findUserById, findUserByHookToken, createUser, setHookToken,
};
