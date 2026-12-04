"use client";

import { useState } from "react";

export default function OpsSetupStart() {
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(""); setMsg("");
    try {
      const r = await fetch("/api/ops/auth/setup/start", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) setMsg(d.message || "If that address is eligible, a setup link has been sent.");
      else setErr(d.error || "Something went wrong.");
    } catch { setErr("Something went wrong. Try again."); } finally { setBusy(false); }
  }

  return (
    <div className="card-narrow">
      <div className="ops-brand" style={{ fontSize: 22, marginBottom: 6 }}>ProdBoard <span>Ops</span></div>
      <p className="muted" style={{ marginTop: 0 }}>First-time setup for a platform owner.</p>
      <div className="panel">
        {msg ? (
          <>
            <p className="ok">{msg}</p>
            <p className="muted" style={{ fontSize: 13 }}>Follow the link in the email to set your password and enrol an authenticator app.</p>
            <a href="/ops/login">Back to sign-in</a>
          </>
        ) : (
          <form onSubmit={submit}>
            <label>Your owner email</label>
            <input className="wide" type="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} />
            {err && <div className="err">{err}</div>}
            <div className="row" style={{ justifyContent: "space-between", marginTop: 16 }}>
              <a href="/ops/login" style={{ fontSize: 13 }}>Back to sign-in</a>
              <button className="btn" type="submit" disabled={busy || !email}>{busy ? "…" : "Send setup link"}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
