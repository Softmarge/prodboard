"use client";

import { useParams } from "next/navigation";
import { useState } from "react";
import { PASSWORD_MIN } from "@/lib/password";

export default function OpsSetup() {
  const params = useParams();
  const token = String(params.token || "");

  const [step, setStep] = useState<"password" | "enroll" | "done">("password");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [secret, setSecret] = useState("");
  const [qr, setQr] = useState("");
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  async function setPassword(e: React.FormEvent) {
    e.preventDefault();
    if (pw !== pw2) { setErr("The two passwords do not match."); return; }
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/ops/auth/setup/password", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, password: pw }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || "Could not set the password."); return; }
      // Begin TOTP enrolment.
      const r2 = await fetch("/api/ops/auth/setup/enroll-start", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token }),
      });
      const d2 = await r2.json().catch(() => ({}));
      if (!r2.ok) { setErr(d2.error || "Could not start enrolment."); return; }
      setSecret(d2.secret); setQr(d2.qr); setStep("enroll");
    } catch { setErr("Something went wrong. Try again."); } finally { setBusy(false); }
  }

  async function verifyEnroll(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/ops/auth/setup/enroll-verify", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token, code: code.trim() }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(d.error || "That code is not right."); return; }
      setCodes(d.recoveryCodes || []); setStep("done");
    } catch { setErr("Something went wrong. Try again."); } finally { setBusy(false); }
  }

  return (
    <div className="card-narrow">
      <div className="ops-brand" style={{ fontSize: 22, marginBottom: 6 }}>ProdBoard <span>Ops</span></div>
      <p className="muted" style={{ marginTop: 0 }}>Account setup</p>

      {step === "password" && (
        <div className="panel">
          <form onSubmit={setPassword}>
            <label>Choose a password (at least {PASSWORD_MIN} characters, a letter and a number)</label>
            <input className="wide" type="password" autoFocus value={pw} onChange={(e) => { setPw(e.target.value); setErr(""); }} />
            <label>Confirm password</label>
            <input className="wide" type="password" value={pw2} onChange={(e) => { setPw2(e.target.value); setErr(""); }} />
            {err && <div className="err">{err}</div>}
            <div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
              <button className="btn" type="submit" disabled={busy || !pw || !pw2}>{busy ? "…" : "Continue"}</button>
            </div>
          </form>
        </div>
      )}

      {step === "enroll" && (
        <div className="panel">
          <p style={{ marginTop: 0 }}>Scan this with an authenticator app (Google Authenticator, 1Password, Authy), then enter the 6-digit code it shows.</p>
          {qr && <img src={qr} alt="Authenticator QR code" style={{ display: "block", margin: "10px auto", borderRadius: 8 }} />}
          <p className="muted" style={{ fontSize: 12, wordBreak: "break-all" }}>Manual key: <code>{secret}</code></p>
          <form onSubmit={verifyEnroll}>
            <label>6-digit code</label>
            <input className="wide" inputMode="numeric" value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setErr(""); }} placeholder="123456" style={{ letterSpacing: 6, textAlign: "center" }} />
            {err && <div className="err">{err}</div>}
            <div className="row" style={{ justifyContent: "flex-end", marginTop: 16 }}>
              <button className="btn" type="submit" disabled={busy || code.length !== 6}>{busy ? "…" : "Confirm and finish"}</button>
            </div>
          </form>
        </div>
      )}

      {step === "done" && (
        <div className="panel">
          <h2 style={{ marginTop: 0 }}>Save your recovery codes</h2>
          <p className="muted" style={{ fontSize: 13 }}>Each code works once if you lose your authenticator. They are shown only now. Store them somewhere safe.</p>
          <div className="codes">{codes.map((c) => <span key={c}>{c}</span>)}</div>
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <button className="btn" onClick={() => { window.location.href = "/ops"; }}>I have saved them, go to Ops</button>
          </div>
        </div>
      )}
    </div>
  );
}
