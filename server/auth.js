// User accounts: sign up, log in, log out, and "who is this request from?".
// Passwords are hashed with scrypt; the login is a signed cookie (HMAC-SHA256) holding
// the user id and an expiry, so no session table is needed. Uses only Node built-ins.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const store = require("./store");

const COOKIE = "am_session";
const MAX_AGE_S = 30 * 24 * 3600; // stay logged in for 30 days
const SECRET = loadSecret();

// AUTH_SECRET in .env wins; otherwise a random one is created once and kept in data/,
// so logins survive restarts.
function loadSecret() {
  if (process.env.AUTH_SECRET) return process.env.AUTH_SECRET;
  const file = path.join(__dirname, "..", "data", ".auth-secret");
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    const secret = crypto.randomBytes(32).toString("hex");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, secret, { mode: 0o600 });
    return secret;
  }
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

function checkPassword(password, stored) {
  const [scheme, saltHex, hashHex] = String(stored).split("$");
  if (scheme !== "scrypt" || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, "hex");
  const actual = crypto.scryptSync(password, Buffer.from(saltHex, "hex"), expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

const sign = (data) => crypto.createHmac("sha256", SECRET).update(data).digest("base64url");

function makeToken(userId) {
  const data = `${userId}.${Math.floor(Date.now() / 1000) + MAX_AGE_S}`;
  return `${data}.${sign(data)}`;
}

function readToken(token) {
  const i = token?.lastIndexOf(".");
  if (!token || i < 0) return null;
  const data = token.slice(0, i);
  const sig = Buffer.from(token.slice(i + 1));
  const good = Buffer.from(sign(data));
  if (sig.length !== good.length || !crypto.timingSafeEqual(sig, good)) return null;
  const [userId, exp] = data.split(".");
  return Number(exp) > Date.now() / 1000 ? userId : null;
}

function getCookie(req, name) {
  for (const part of (req.headers.cookie || "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

function setSessionCookie(res, userId) {
  res.setHeader("Set-Cookie", `${COOKIE}=${makeToken(userId)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${MAX_AGE_S}`);
}

function clearSessionCookie(res) {
  res.setHeader("Set-Cookie", `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
}

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email, createdAt: u.createdAt });

// ---------- Agent tokens ----------
// Each account has one token. Hooks and the Codex runner send it as
// "Authorization: Bearer <token>" so the server knows whose session an event belongs to.
// It can only post events, not read them, and can be replaced from the Settings page.
const newHookToken = () => `am_${crypto.randomBytes(24).toString("hex")}`;

async function hookToken(userId, { regenerate = false } = {}) {
  const user = await store.findUserById(userId);
  if (!user) return null;
  if (user.hookToken && !regenerate) return user.hookToken;
  const token = newHookToken();
  await store.setHookToken(userId, token);
  return token;
}

// The user an agent event is from, by its bearer token; null if missing or unknown.
async function userFromHookToken(req) {
  const m = (req.headers.authorization || "").match(/^Bearer\s+(am_[0-9a-f]{48})$/);
  if (!m) return null;
  return store.findUserByHookToken(m[1]);
}

// Returns the logged-in user for this request, or null.
async function currentUser(req) {
  const userId = readToken(getCookie(req, COOKIE));
  if (!userId) return null;
  const user = await store.findUserById(userId);
  return user ? publicUser(user) : null;
}

function validate({ name, email, password }, signingUp) {
  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "Enter a valid email address.";
  if (typeof password !== "string" || !password) return "Enter your password.";
  if (signingUp) {
    if (typeof name !== "string" || !name.trim()) return "Enter your name.";
    if (name.trim().length > 60) return "Name must be 60 characters or fewer.";
    if (password.length < 8) return "Password must be at least 8 characters.";
    if (password.length > 200) return "Password is too long.";
  }
  return null;
}

async function signup(body, res) {
  const error = validate(body, true);
  if (error) return { status: 400, data: { error } };
  const email = body.email.trim().toLowerCase();
  if (await store.findUserByEmail(email)) {
    return { status: 409, data: { error: "An account with this email already exists." } };
  }
  const user = await store.createUser({
    id: crypto.randomUUID(),
    name: body.name.trim(),
    email,
    passwordHash: hashPassword(body.password),
    hookToken: newHookToken(),
    createdAt: new Date().toISOString(),
  });
  setSessionCookie(res, user.id);
  return { status: 201, data: publicUser(user) };
}

async function login(body, res) {
  const error = validate(body, false);
  if (error) return { status: 400, data: { error } };
  const user = await store.findUserByEmail(body.email.trim().toLowerCase());
  if (!user || !checkPassword(body.password, user.passwordHash)) {
    return { status: 401, data: { error: "Wrong email or password." } };
  }
  setSessionCookie(res, user.id);
  return { status: 200, data: publicUser(user) };
}

module.exports = {
  currentUser, signup, login, clearSessionCookie, hookToken, userFromHookToken,
  hashPassword, checkPassword, makeToken, readToken,
};
