"use client";

import { useState } from "react";

export default function OpsLogin() {
  const [step, setStep] = useState<"password" | "totp">("password");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [recovery, setRecovery] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submitPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/ops/auth/login", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: email.trim(), password }),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok && d.totpRequired) { setStep("totp"); setPassword(""); }
      else setErr(d.error || "Invalid credentials.");
    } catch { setErr("Something went wrong. Try again."); } finally { setBusy(false); }
  }

  async function submitTotp(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const body = useRecovery ? { recoveryCode: recovery.trim() } : { code: code.trim() };
      const r = await fetch("/api/ops/auth/totp", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
      });
      const d = await r.json().catch(() => ({}));
      if (r.ok) { window.location.href = "/ops"; return; }
      setErr(d.error || "That code is not right.");
      if (r.status === 440) setStep("password");
    } catch { setErr("Something went wrong. Try again."); } finally { setBusy(false); }
  }

  return (
    <div className="card-narrow">
      <div className="ops-brand" style={{ fontSize: 22, marginBottom: 6 }}>ProdBoard <span>Ops</span></div>
      <p className="muted" style={{ marginTop: 0 }}>Platform owner sign-in.</p>
      <div className="panel">
        {step === "password" ? (
          <form onSubmit={submitPassword}>
            <label>Email</label>
            <input className="wide" type="email" autoFocus value={email} onChange={(e) => { setEmail(e.target.value); setErr(""); }} />
            <label>Password</label>
            <input className="wide" type="password" value={password} onChange={(e) => { setPassword(e.target.value); setErr(""); }} />
            {err && <div className="err">{err}</div>}
            <div className="row" style={{ justifyContent: "space-between", marginTop: 16 }}>
              <a href="/ops/setup/start" style={{ fontSize: 13 }}>First-time setup</a>
              <button className="btn" type="submit" disabled={busy || !email || !password}>{busy ? "…" : "Continue"}</button>
            </div>
          </form>
        ) : (
          <form onSubmit={submitTotp}>
            {!useRecovery ? (
              <>
                <label>Authenticator code</label>
                <input className="wide" inputMode="numeric" autoFocus value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setErr(""); }} placeholder="123456" style={{ letterSpacing: 6, textAlign: "center" }} />
              </>
            ) : (
              <>
                <label>Recovery code</label>
                <input className="wide" autoFocus value={recovery} onChange={(e) => { setRecovery(e.target.value); setErr(""); }} placeholder="XXXXXXXXXX" style={{ textAlign: "center" }} />
              </>
            )}
            {err && <div className="err">{err}</div>}
            <div className="row" style={{ justifyContent: "space-between", marginTop: 16 }}>
              <button type="button" className="btn ghost" style={{ padding: "6px 10px", fontSize: 13 }} onClick={() => { setUseRecovery(!useRecovery); setErr(""); }}>
                {useRecovery ? "Use authenticator" : "Use a recovery code"}
              </button>
              <button className="btn" type="submit" disabled={busy || (useRecovery ? !recovery : code.length !== 6)}>{busy ? "…" : "Sign in"}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
