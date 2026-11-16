import { createContext, useCallback, useContext, useEffect, useState } from "react";

// The logged-in account. The server keeps the login in an HttpOnly cookie, so the
// browser never sees a token: we just ask /api/auth/me who we are.
const AuthContext = createContext(null);

async function post(path, body) {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Server answered ${res.status}`);
  return data;
}

export function AuthProvider({ children }) {
  // undefined = still checking, null = logged out
  const [user, setUser] = useState(undefined);

  useEffect(() => {
    fetch("/api/auth/me")
      .then((res) => (res.ok ? res.json() : null))
      .then(setUser)
      .catch(() => setUser(null));
  }, []);

  const login = useCallback(async (email, password) => setUser(await post("/api/auth/login", { email, password })), []);
  const signup = useCallback(async (name, email, password) => setUser(await post("/api/auth/signup", { name, email, password })), []);
  const logout = useCallback(async () => {
    await post("/api/auth/logout").catch(() => {});
    setUser(null);
  }, []);
  // Called when the server answers 401 mid-session (cookie expired).
  const expired = useCallback(() => setUser(null), []);

  return (
    <AuthContext.Provider value={{ user, login, signup, logout, expired }}>{children}</AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}

export function AuthPage() {
  const { login, signup } = useAuth();
  const [mode, setMode] = useState("login"); // login | signup
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const signingUp = mode === "signup";

  const submit = async (e) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (signingUp) await signup(name, email, password);
      else await login(email, password);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  const switchMode = () => {
    setMode(signingUp ? "login" : "signup");
    setError("");
  };

  return (
    <div className="auth-page">
      <form className="card auth-card" onSubmit={submit} noValidate>
        <div className="brand">
          <svg className="logo" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 12h4l3-8 4 16 3-8h4" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <div>
            <h1>Agent Monitor</h1>
            <p className="sub">Claude Code &amp; Codex, live</p>
          </div>
        </div>

        <h2>{signingUp ? "Create your account" : "Log in"}</h2>

        {signingUp && (
          <label>
            <span>Name</span>
            <input className="input" value={name} maxLength={60} autoComplete="name" autoFocus required onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label>
          <span>Email</span>
          <input className="input" type="email" value={email} autoComplete="email" autoFocus={!signingUp} required onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          <span>Password</span>
          <input
            className="input" type="password" value={password} required
            minLength={signingUp ? 8 : undefined}
            autoComplete={signingUp ? "new-password" : "current-password"}
            onChange={(e) => setPassword(e.target.value)}
          />
          {signingUp && <small className="muted">At least 8 characters.</small>}
        </label>

        {error && <p className="auth-error" role="alert">{error}</p>}

        <button type="submit" className="btn primary" disabled={busy}>
          {busy ? "Please wait…" : signingUp ? "Sign up" : "Log in"}
        </button>

        <p className="auth-switch muted">
          {signingUp ? "Already have an account?" : "New here?"}{" "}
          <button type="button" className="link" onClick={switchMode}>
            {signingUp ? "Log in" : "Create an account"}
          </button>
        </p>
      </form>
    </div>
  );
}
