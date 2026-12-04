"use client";

import { useState } from "react";

// Prompts for a fresh authenticator code to satisfy a step-up requirement
// (FRD F-OPS-2FA-3), then calls onDone so the caller can retry its action.
export default function StepUp({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit() {
    setBusy(true);
    setErr("");
    try {
      const r = await fetch("/api/ops/auth/stepup", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (r.ok) { onDone(); return; }
      const d = await r.json().catch(() => ({}));
      setErr(d.error || "That code is not right.");
    } catch {
      setErr("Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-scrim" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h2 style={{ margin: "0 0 6px" }}>Confirm it is you</h2>
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>Enter the current code from your authenticator app to continue.</p>
        <input
          className="wide"
          inputMode="numeric"
          autoFocus
          value={code}
          onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setErr(""); }}
          onKeyDown={(e) => { if (e.key === "Enter" && code.length === 6) submit(); }}
          placeholder="123456"
          style={{ letterSpacing: 6, textAlign: "center" }}
        />
        {err && <div className="err">{err}</div>}
        <div className="row" style={{ justifyContent: "flex-end", marginTop: 14 }}>
          <button className="btn ghost" onClick={onCancel}>Cancel</button>
          <button className="btn" disabled={busy || code.length !== 6} onClick={submit}>{busy ? "Checking…" : "Confirm"}</button>
        </div>
      </div>
    </div>
  );
}
