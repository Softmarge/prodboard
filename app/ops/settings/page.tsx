"use client";

import { useEffect, useState } from "react";
import StepUp from "../_components/StepUp";

type Settings = { email: string; enrolledAt: string | null; lastSignInAt: string | null; recoveryRemaining: number };

export default function OpsSettings() {
  const [s, setS] = useState<Settings | null>(null);
  const [err, setErr] = useState("");
  const [stepUp, setStepUp] = useState(false);
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function load() {
    try {
      const r = await fetch("/api/ops/settings");
      if (r.status === 401) { window.location.href = "/ops/login"; return; }
      const d = await r.json().catch(() => ({}));
      if (r.ok) setS(d); else setErr(d.error || "Could not load.");
    } catch { setErr("Could not load."); }
  }
  useEffect(() => { load(); }, []);

  async function regenerate() {
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/ops/settings/recovery", { method: "POST" });
      if (r.status === 401) {
        const d = await r.json().catch(() => ({}));
        if (d.stepUp) { setStepUp(true); return; }
        window.location.href = "/ops/login"; return;
      }
      const d = await r.json().catch(() => ({}));
      if (r.ok) { setCodes(d.recoveryCodes || []); load(); } else setErr(d.error || "Could not regenerate.");
    } catch { setErr("Could not regenerate."); } finally { setBusy(false); }
  }

  if (!s) return <><h1>Settings</h1>{err ? <div className="err">{err}</div> : <p className="muted">Loading…</p>}</>;

  return (
    <>
      {stepUp && <StepUp onDone={() => { setStepUp(false); regenerate(); }} onCancel={() => setStepUp(false)} />}
      <h1>Settings</h1>

      <h2>Account</h2>
      <div className="panel" style={{ fontSize: 14 }}>
        <div>Email: <b>{s.email}</b></div>
        <div>Authenticator enrolled: <b>{s.enrolledAt ? new Date(s.enrolledAt).toLocaleDateString() : "no"}</b></div>
        <div>Last sign-in: <b>{s.lastSignInAt ? new Date(s.lastSignInAt).toLocaleString() : "-"}</b></div>
      </div>

      <h2>Recovery codes</h2>
      <div className="panel">
        <p style={{ marginTop: 0 }} className="muted">{s.recoveryRemaining} unused code{s.recoveryRemaining === 1 ? "" : "s"} remaining. Regenerating invalidates the old set and needs a fresh authenticator code.</p>
        {codes.length > 0 && (
          <>
            <p className="ok" style={{ fontSize: 13 }}>New codes, shown once. Save them now.</p>
            <div className="codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
          </>
        )}
        {err && <div className="err">{err}</div>}
        <button className="btn" disabled={busy} onClick={regenerate}>{busy ? "…" : "Regenerate recovery codes"}</button>
      </div>

      <p className="muted" style={{ fontSize: 12 }}>Push notifications and device management arrive in Phase 2. There is no self-serve 2FA reset by design; recovery uses a code, or a break-glass database script (see the runbook).</p>
    </>
  );
}
