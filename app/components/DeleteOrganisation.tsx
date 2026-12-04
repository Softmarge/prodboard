"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import PasswordInput from "./PasswordInput";
import { ExportButton, fmtWhenLocal, useFocusTrap } from "./orgDeletionClient";

type Counts = { members: number; products: number; tasks: number };

const PAUSE_DAYS = 14;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// FRD 5.1: the Danger zone at the bottom of Org settings (admins only; the
// whole modal is admin-only).
export function DangerZone({ orgName, counts, loading, flash }: { orgName: string; counts: Counts | null; loading: boolean; flash: (m: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <section className="dangerzone" aria-labelledby="dangerzone-h">
      <h3 id="dangerzone-h">Danger zone</h3>
      <div className="dangerrow">
        <div>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Export workspace data</div>
          <div className="hint">Download everything in this workspace as a JSON file. Board CSV export is also available from the board.</div>
        </div>
        <ExportButton className="btn sm" onError={flash} />
      </div>
      <div className="dangerrow">
        <div>
          <div style={{ fontWeight: 600, fontSize: 13 }}>Delete this organisation</div>
          <div className="hint">Locks the workspace for everyone now and permanently deletes all its data after {PAUSE_DAYS} days. Any admin can cancel during that time.</div>
        </div>
        <button type="button" className="btn sm danger-outline" onClick={() => setOpen(true)} disabled={loading || !orgName}>Delete organisation…</button>
      </div>
      {open && counts && <DeleteOrgModal orgName={orgName} counts={counts} onClose={() => setOpen(false)} flash={flash} />}
    </section>
  );
}

type Errs = { orgName?: string; password?: string; code?: string; general?: string };

async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  const res = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

// FRD 5.2: three steps in one modal. Nothing changes until the final button.
function DeleteOrgModal({ orgName, counts, onClose, flash }: { orgName: string; counts: Counts; onClose: () => void; flash: (m: string) => void }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [name, setName] = useState("");
  const [pw, setPw] = useState("");
  const [ack, setAck] = useState(false);
  const [reason, setReason] = useState("");
  const [code, setCode] = useState("");
  const [errs, setErrs] = useState<Errs>({});
  const [busy, setBusy] = useState(false);
  const [masked, setMasked] = useState("");
  const [resendIn, setResendIn] = useState(0);
  const ref = useFocusTrap(onClose);

  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  // Move focus to the new step's first field.
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(step === 1 ? "button.btn" : "input");
    el?.focus();
  }, [step, ref]);

  const deleteOn = fmtWhenLocal(new Date(Date.now() + PAUSE_DAYS * 24 * 60 * 60_000).toISOString());
  const nameOk = name === orgName;
  const canSend = nameOk && !!pw && ack && !busy;

  function apply(r: { status: number; data: any }) {
    const msg = r.data?.error || "Something went wrong. Try again.";
    const f = r.data?.field as keyof Errs | undefined;
    setErrs(f ? { [f]: msg } : { general: msg });
  }

  async function sendCode(isResend = false) {
    setBusy(true); setErrs({});
    try {
      const r = await post("/api/admin/org/delete/start", { orgName: name, password: pw, exportAck: ack });
      if (!r.ok) {
        apply(r);
        // A wrong name or password belongs to step 2.
        if (isResend && (r.data?.field === "orgName" || r.data?.field === "password")) setStep(2);
        return;
      }
      setMasked(r.data.maskedEmail || "your email");
      setResendIn(60);
      setCode("");
      setStep(3);
      if (isResend) flash("A new code is on its way");
    } catch { setErrs({ general: "Could not reach the server. Check your connection and try again." }); } finally { setBusy(false); }
  }

  async function confirm() {
    if (!/^\d{6}$/.test(code)) { setErrs({ code: "Enter the 6-digit code from the email." }); return; }
    setBusy(true); setErrs({});
    try {
      const r = await post("/api/admin/org/delete/confirm", { code, reason: reason.trim() || undefined });
      if (!r.ok) { apply(r); return; }
      // The workspace is now locked; the server renders the locked screen.
      window.location.reload();
    } catch { setErrs({ general: "Could not reach the server. Check your connection and try again." }); } finally { setBusy(false); }
  }

  async function copyName() {
    try { await navigator.clipboard.writeText(orgName); flash("Organisation name copied"); } catch { flash("Copy failed. Select the name and copy it."); }
  }

  const errEl = (id: string, m?: string) => (m ? <div id={id} className="err" role="alert">{m}</div> : null);

  // Portalled to <body>: the Org settings modal is transformed, which would
  // otherwise trap this fixed-position dialog and its scrim inside it.
  return createPortal(
    <>
      <div className="scrim" onClick={onClose} style={{ zIndex: 70 }} />
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="orgdel-title" style={{ zIndex: 80 }}>
        <div className="dhead"><h2 id="orgdel-title">Delete {orgName}?</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <div className="orgdel-steps">Step {step} of 3 · {step === 1 ? "Understand" : step === 2 ? "Confirm identity" : "Verify"}</div>

          {step === 1 && (
            <>
              <ul className="orgdel-list">
                <li>All {plural(counts.members, "member")} lose access now.</li>
                <li>All {plural(counts.products, "product")}, {plural(counts.tasks, "task")}, their history, teams and invites are permanently deleted on <b>{deleteOn}</b>.</li>
                <li>Every member is emailed.</li>
                <li>Any admin can cancel until then. After that it cannot be undone.</li>
              </ul>
              <p className="hint" style={{ marginBottom: 12, fontSize: 13 }}>Download an export first if you need a copy of anything.</p>
              <div style={{ display: "flex", gap: 8, justifyContent: "space-between", flexWrap: "wrap" }}>
                <ExportButton className="btn sm" onError={(m) => setErrs({ general: m })} />
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
                  <button type="button" className="btn primary sm" onClick={() => { setErrs({}); setStep(2); }}>Continue</button>
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <>
              <div className="field req">
                <label htmlFor="orgdel-name">Type the organisation name to confirm</label>
                <div className="orgdel-copy" aria-label="Organisation name"><span>{orgName}</span><button type="button" className="btn ghost sm" onClick={copyName}>Copy</button></div>
                <input
                  id="orgdel-name" value={name} onChange={(e) => { setName(e.target.value); setErrs((x) => ({ ...x, orgName: undefined })); }}
                  autoComplete="off" spellCheck={false}
                  aria-invalid={(!!errs.orgName || (name.length >= orgName.length && !nameOk)) || undefined}
                  aria-describedby={errs.orgName || (name.length >= orgName.length && !nameOk) ? "orgdel-name-err" : undefined}
                />
                {errEl("orgdel-name-err", errs.orgName || (name.length >= orgName.length && !nameOk ? "That doesn't match yet. It is case-sensitive." : undefined))}
              </div>
              <div className="field req">
                <label htmlFor="orgdel-pw">Your password</label>
                <PasswordInput id="orgdel-pw" value={pw} onChange={(v) => { setPw(v); setErrs((x) => ({ ...x, password: undefined })); }} describedBy={errs.password ? "orgdel-pw-err" : undefined} invalid={!!errs.password} />
                {errEl("orgdel-pw-err", errs.password)}
              </div>
              <label className="checkrow">
                <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} aria-required="true" />
                <span>I have exported what we need, or we don&apos;t need an export</span>
              </label>
              <div className="field">
                <label htmlFor="orgdel-reason">Reason (optional)</label>
                <textarea id="orgdel-reason" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 500))} maxLength={500} rows={2} aria-describedby="orgdel-reason-hint" />
                <div id="orgdel-reason-hint" className="hint">Kept in the deletion record. {500 - reason.length} characters left.</div>
              </div>
              {errEl("orgdel-general", errs.general)}
              <div style={{ display: "flex", gap: 8, justifyContent: "space-between", marginTop: 8 }}>
                <button type="button" className="btn sm" onClick={() => setStep(1)}>Back</button>
                <button type="button" className="btn primary sm" onClick={() => sendCode(false)} disabled={!canSend}>{busy ? "Sending…" : "Send code"}</button>
              </div>
            </>
          )}

          {step === 3 && (
            <>
              <p style={{ fontSize: 14, marginBottom: 10 }}>We sent a 6-digit code to <b>{masked}</b>. It expires in 10 minutes.</p>
              <div className="field req">
                <label htmlFor="orgdel-code">Code</label>
                <input
                  id="orgdel-code" value={code} onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setErrs((x) => ({ ...x, code: undefined })); }}
                  inputMode="numeric" autoComplete="one-time-code" maxLength={6} style={{ letterSpacing: 4, fontSize: 18 }}
                  aria-invalid={!!errs.code || undefined} aria-describedby={errs.code ? "orgdel-code-err" : undefined}
                />
                {errEl("orgdel-code-err", errs.code)}
              </div>
              {errEl("orgdel-general3", errs.general)}
              <div style={{ display: "flex", gap: 8, justifyContent: "space-between", alignItems: "center", marginTop: 8, flexWrap: "wrap" }}>
                <button type="button" className="btn ghost sm" onClick={() => sendCode(true)} disabled={resendIn > 0 || busy}>
                  {resendIn > 0 ? `Resend code in ${resendIn}s` : "Resend code"}
                </button>
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn sm" onClick={onClose}>Cancel</button>
                  <button type="button" className="btn danger sm" onClick={confirm} disabled={busy || code.length !== 6}>{busy ? "Deleting…" : `Delete organisation in ${PAUSE_DAYS} days`}</button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </>,
    document.body,
  );
}
