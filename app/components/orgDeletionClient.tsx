"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import PasswordInput from "./PasswordInput";

// Shared client pieces for Delete Organisation: the export download, dates in
// the viewer's own time zone, the focus trap and the cancel dialog.

const DAY_MS = 24 * 60 * 60_000;

// Exact date, time and zone, in the viewer's time zone (FR-16, copy rules).
export function fmtWhenLocal(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleString("en-GB", {
    weekday: "short", day: "numeric", month: "long", year: "numeric",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short", ...(timeZone ? { timeZone } : {}),
  });
}

export function fmtDayLocal(iso: string, timeZone?: string): string {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", ...(timeZone ? { timeZone } : {}) });
}

// Renders on the server in Lagos time (stable for hydration), then switches to
// the viewer's own zone once mounted.
export function When({ iso, dayOnly }: { iso: string; dayOnly?: boolean }) {
  const fmt = dayOnly ? fmtDayLocal : fmtWhenLocal;
  const [text, setText] = useState(() => fmt(iso, "Africa/Lagos"));
  useEffect(() => { setText(fmt(iso)); }, [iso, fmt]);
  return <span>{text}</span>;
}

export function useDaysLeft(iso: string | null): number | null {
  const calc = () => (iso ? Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / DAY_MS)) : null);
  const [n, setN] = useState<number | null>(calc);
  useEffect(() => {
    setN(calc());
    const t = setInterval(() => setN(calc()), 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [iso]);
  return n;
}

export function daysText(n: number | null): string {
  if (n === null) return "";
  return n === 1 ? "1 day left" : `${n} days left`;
}

// Downloads the workspace export through fetch so the button can show progress.
export async function downloadExport(): Promise<void> {
  const res = await fetch("/api/admin/org/export", { cache: "no-store" });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || "The export failed. Try again.");
  }
  const blob = await res.blob();
  const cd = res.headers.get("content-disposition") || "";
  const name = /filename="([^"]+)"/.exec(cd)?.[1] || "prodboard-export.json";
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function ExportButton({ className = "btn sm", onError }: { className?: string; onError?: (m: string) => void }) {
  const [busy, setBusy] = useState(false);
  async function go() {
    setBusy(true);
    try { await downloadExport(); } catch (e) { onError?.((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <button type="button" className={className} onClick={go} disabled={busy} aria-busy={busy}>
      {busy ? "Preparing export…" : "Download export"}
    </button>
  );
}

// Keeps Tab inside a dialog, focuses its first field, closes on Escape, and
// returns focus to whatever opened it.
export function useFocusTrap(onEscape: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const escRef = useRef(onEscape);
  escRef.current = onEscape;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const opener = document.activeElement as HTMLElement | null;
    const focusables = () =>
      Array.from(el.querySelectorAll<HTMLElement>('a[href],button:not([disabled]),input:not([disabled]),textarea:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])'))
        .filter((x) => x.offsetParent !== null || x === document.activeElement);
    const firstField = el.querySelector<HTMLElement>("input:not([disabled]),textarea:not([disabled])") || focusables()[0];
    firstField?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") { e.preventDefault(); escRef.current(); return; }
      if (e.key !== "Tab") return;
      const f = focusables();
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    el.addEventListener("keydown", onKey);
    return () => { el.removeEventListener("keydown", onKey); opener?.focus?.(); };
  }, []);
  return ref;
}

// Small dialog: re-enter your password to cancel the deletion (FR-17).
export function CancelDeletionDialog({ orgName, onClose, onDone }: { orgName: string; onClose: () => void; onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useFocusTrap(onClose);
  async function submit() {
    if (!pw) { setErr("Enter your password."); return; }
    setBusy(true); setErr("");
    try {
      const res = await fetch("/api/admin/org/delete/cancel", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pw }) });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(d.error || "Could not cancel. Try again."); return; }
      onDone();
    } catch { setErr("Could not cancel. Check your connection and try again."); } finally { setBusy(false); }
  }
  return createPortal(
    <>
      <div className="scrim" onClick={onClose} style={{ zIndex: 70 }} />
      <div ref={ref} className="modal" role="dialog" aria-modal="true" aria-labelledby="orgdel-cancel-title" style={{ zIndex: 80, width: "min(420px,94vw)", textAlign: "left" }}>
        <div className="dhead"><h2 id="orgdel-cancel-title">Cancel deletion of {orgName}?</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <p className="hint" style={{ marginBottom: 10, fontSize: 13 }}>The workspace opens again for everyone and every member is emailed.</p>
          <div className="field">
            <label htmlFor="orgdel-cancel-pw">Your password</label>
            <PasswordInput id="orgdel-cancel-pw" value={pw} onChange={setPw} describedBy={err ? "orgdel-cancel-err" : undefined} invalid={!!err} />
            {err && <div id="orgdel-cancel-err" className="err" role="alert">{err}</div>}
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button type="button" className="btn sm" onClick={onClose}>Keep scheduled</button>
            <button type="button" className="btn primary sm" onClick={submit} disabled={busy}>{busy ? "Cancelling…" : "Cancel deletion"}</button>
          </div>
        </div>
      </div>
    </>,
    document.body,
  );
}
