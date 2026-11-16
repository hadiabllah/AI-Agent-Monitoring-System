// Tests password hashing and the signed login cookie (no server or account needed).
const test = require("node:test");
const assert = require("node:assert");

process.env.AUTH_SECRET = "test-secret";
const auth = require("../server/auth");

test("a password checks against its own hash only", () => {
  const stored = auth.hashPassword("correct horse");
  assert.match(stored, /^scrypt\$[0-9a-f]+\$[0-9a-f]+$/);
  assert.ok(auth.checkPassword("correct horse", stored));
  assert.ok(!auth.checkPassword("wrong horse", stored));
  assert.notStrictEqual(auth.hashPassword("correct horse"), stored, "salt makes each hash different");
});

test("a login token round-trips and rejects tampering", () => {
  const token = auth.makeToken("user-1");
  assert.strictEqual(auth.readToken(token), "user-1");
  assert.strictEqual(auth.readToken(token.replace("user-1", "user-2")), null);
  assert.strictEqual(auth.readToken(token.slice(0, -2) + "xx"), null);
  assert.strictEqual(auth.readToken("garbage"), null);
  assert.strictEqual(auth.readToken(null), null);
});
