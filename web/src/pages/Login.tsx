import { useState, type FormEvent } from "react";
import { api, ApiError } from "../lib/api";
import type { ServerConfig, User } from "../lib/types";

const DEMO_ACCOUNTS = [
  { label: "Active student", email: "student@vitwallah.in", password: "vit12345" },
  { label: "Expired subscription", email: "expired@vitwallah.in", password: "vit12345" },
  { label: "Demo student", email: "demo@vitwallah.in", password: "vit12345" },
];

export default function Login({ onLogin }: { onLogin: (user: User, config: ServerConfig) => void }) {
  const [email, setEmail] = useState("student@vitwallah.in");
  const [password, setPassword] = useState("vit12345");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api.login(email, password);
      onLogin(res.user, res.config);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Login failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-card">
        <div className="login-brand">
          <span className="brand-mark big">VW</span>
          <div>
            <h1>VITWallah</h1>
            <p>Paid course lectures. Secure streaming and offline downloads.</p>
          </div>
        </div>
        <form onSubmit={submit} className="form">
          <label>
            Email
            <input type="email" value={email} autoComplete="username" onChange={(e) => setEmail(e.target.value)} required />
          </label>
          <label>
            Password
            <input type="password" value={password} autoComplete="current-password" onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {error && <div className="alert alert-error">{error}</div>}
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "Signing in…" : "Sign in"}
          </button>
        </form>
        <div className="demo-accounts">
          <p className="muted">Demo accounts (password: vit12345)</p>
          {DEMO_ACCOUNTS.map((a) => (
            <button
              key={a.email}
              type="button"
              className="chip"
              onClick={() => {
                setEmail(a.email);
                setPassword(a.password);
              }}
            >
              {a.label}: {a.email}
            </button>
          ))}
        </div>
        <p className="credit">Developed by Shaurya</p>
      </div>
    </div>
  );
}
