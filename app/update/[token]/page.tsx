"use client";
import { Suspense, useEffect, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import BrandLogo from "@/app/components/BrandLogo";
import PasswordInput from "@/app/components/PasswordInput";
import { passwordProblem, PASSWORD_MIN } from "@/lib/password";

// Request Update (F-TASK-10): the page the email's buttons open. Opening it
// changes nothing; the owner confirms their answer here. Owners without an
// account are then offered one.

type Info = {
  state: "open" | "responded" | "expired" | "superseded";
  recipientName: string;
  requesterName: string;
  message: string | null;
  responseType: string | null;
  task: { title: string; product: string | null; status: string; dueDate: string | null };
  canOnboard: boolean;
  prefill: { firstName: string; surname: string; email: string };
};

function fmtDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function UpdateFlow() {
  const router = useRouter();
  const { token } = useParams<{ token: string }>();
  const pre = useSearchParams().get("a");
  const [info, setInfo] = useState<Info | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [choice, setChoice] = useState<"completed" | "update">(pre === "completed" ? "completed" : "update");
  const [note, setNote] = useState("");
  const [blocked, setBlocked] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  // after answering: thanks -> onboarding offer -> form | closed
  const [phase, setPhase] = useState<"answer" | "thanks" | "onboard" | "closed">("answer");
  const [offer, setOffer] = useState(false);
  const [answered, setAnswered] = useState<string | null>(null);
  const [firstName, setFirstName] = useState("");
  const [surname, setSurname] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [autoSending, setAutoSending] = useState(false);
  const autoTried = useRef(false); // send the one-click answer at most once

  // Send the owner's answer. Shared by the form and the one-click "Task completed" link.
  async function send(action: "completed" | "update", text: string, isBlocked: boolean): Promise<string | null> {
    const res = await fetch(`/api/update-request/${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, note: text || undefined, blocked: action === "update" ? isBlocked : undefined }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) return d.error || "Could not send your answer.";
    setAnswered(d.responseType); setOffer(!!d.canOnboard); setPhase("thanks");
    return null;
  }

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch(`/api/update-request/${encodeURIComponent(token)}`);
        const d = await res.json().catch(() => ({}));
        if (!res.ok) { setLoadErr(d.error || "This link is not valid."); return; }
        setInfo(d);
        setFirstName(d.prefill?.firstName || "");
        setSurname(d.prefill?.surname || "");
        if (d.state === "responded") { setAnswered(d.responseType); setOffer(!!d.canOnboard); setPhase("thanks"); return; }
        // One click from the email's "Task completed" button: record it right away.
        if (d.state === "open" && pre === "completed" && !autoTried.current) {
          autoTried.current = true;
          setAutoSending(true);
          const problem = await send("completed", "", false).catch(() => "Network error. Try again.");
          if (problem) setErr(problem);
          setAutoSending(false);
        }
      } catch { setLoadErr("Network error. Refresh to try again."); }
    })();
  }, [token]);

  async function submit() {
    if (choice === "update" && !note.trim()) { setErr("Type your update first."); return; }
    setErr(""); setBusy(true);
    const problem = await send(choice, note.trim(), blocked).catch(() => "Network error. Try again.");
    if (problem) setErr(problem);
    setBusy(false);
  }

  async function notNow() {
    setBusy(true);
    await fetch(`/api/update-request/${encodeURIComponent(token)}/decline`, { method: "POST" }).catch(() => {});
    setBusy(false); setPhase("closed");
  }

  async function onboard(e: React.FormEvent) {
    e.preventDefault();
    if (!firstName.trim() || !surname.trim()) { setErr("Enter your first name and surname."); return; }
    const p = passwordProblem(password);
    if (p) { setErr(p); return; }
    if (password !== confirm) { setErr("Passwords do not match."); return; }
    if (!accepted) { setErr("Please accept the Terms of Service and Privacy Policy to continue."); return; }
    setErr(""); setBusy(true);
    try {
      const res = await fetch(`/api/update-request/${encodeURIComponent(token)}/onboard`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ firstName, surname, password, acceptedTerms: accepted }),
      });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(d.error || "Could not create your account."); setBusy(false); return; }
      router.push("/dashboard"); router.refresh();
    } catch { setErr("Network error. Try again."); setBusy(false); }
  }

  if (loadErr) {
    return (<><h1>Update request</h1><div className="err">{loadErr}</div></>);
  }
  if (!info) return <div className="hint">Loading…</div>;
  if (autoSending) return (<><h1>Marking the task completed…</h1><div className="hint">One moment.</div></>);

  const t = info.task;
  const summary = (
    <div style={{ margin: "10px 0 14px", padding: "10px 12px", border: "1px solid var(--border)", borderRadius: 10 }}>
      <div style={{ fontWeight: 600 }}>{t.title}</div>
      <div className="hint" style={{ marginTop: 2 }}>
        {[t.product, t.status, t.dueDate ? `Due ${fmtDay(t.dueDate)}` : null].filter(Boolean).join(" · ")}
      </div>
    </div>
  );

  if (info.state === "expired" || info.state === "superseded") {
    return (
      <>
        <h1>This link is no longer active</h1>
        {summary}
        <div className="err">{info.state === "expired" ? "It has expired." : "A newer request was sent for this task."} Use the latest email from ProdBoard, or reply to {info.requesterName} directly.</div>
      </>
    );
  }

  if (phase === "answer") {
    return (
      <>
        <h1>Update requested</h1>
        <p className="lead">Hi {info.recipientName}, {info.requesterName} would like an update on this task.</p>
        {summary}
        {info.message ? <div style={{ borderLeft: "3px solid var(--accent, #00A9B2)", padding: "4px 10px", marginBottom: 14, whiteSpace: "pre-wrap" }}>{info.message}</div> : null}
        <div className="choicehead">Has the task been resolved?</div>
        <div className="choicegrid" role="radiogroup" aria-label="Has the task been resolved?">
          <button type="button" role="radio" aria-checked={choice === "completed"} className="choicecard" onClick={() => setChoice("completed")}>
            <span className="choicedot" aria-hidden="true" />
            <span><span className="choicetitle">Yes, it's completed</span><span className="choicesub">Send it to {info.requesterName} to confirm</span></span>
          </button>
          <button type="button" role="radio" aria-checked={choice === "update"} className="choicecard" onClick={() => setChoice("update")}>
            <span className="choicedot" aria-hidden="true" />
            <span><span className="choicetitle">Not yet</span><span className="choicesub">Share progress or a blocker</span></span>
          </button>
        </div>
        {choice === "completed" ? (
          <div className="field">
            <label htmlFor="note">Closing note (optional)</label>
            <textarea id="note" value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={1000} placeholder="anything the manager should know, e.g. where to find the deliverable" />
            <div className="hint" style={{ marginTop: 4 }}>The task moves to In review and {info.requesterName} is asked to confirm.</div>
          </div>
        ) : (
          <>
            <div className="field req">
              <label htmlFor="note">Your update</label>
              <textarea id="note" required aria-required="true" value={note} onChange={(e) => { setNote(e.target.value); if (err) setErr(""); }} rows={4} maxLength={1000} placeholder={blocked ? "what is blocking you and what you are waiting on" : "what has moved, what is left, and when you expect to finish"} />
            </div>
            <label className="checkrow">
              <input type="checkbox" checked={blocked} onChange={(e) => setBlocked(e.target.checked)} />
              <span>I'm blocked on this task<span className="choicesub">The task moves to Blocked and your note becomes the blocker.</span></span>
            </label>
          </>
        )}
        {err && <div className="err">{err}</div>}
        {choice === "update" && !note.trim() ? <div className="hint" style={{ marginBottom: 6 }}>Write your update to send it.</div> : null}
        <button className="btn primary" onClick={submit} disabled={busy || (choice === "update" && !note.trim())} style={{ width: "100%", marginTop: 6 }}>
          {busy ? "Sending…" : choice === "completed" ? "Confirm task completed" : "Send update"}
        </button>
      </>
    );
  }

  if (phase === "onboard") {
    return (
      <>
        <h1>Set up your ProdBoard account</h1>
        <p className="lead">You'll see every task assigned to you and can update them directly.</p>
        <form onSubmit={onboard}>
          <div className="field"><label>Email</label><input value={info.prefill.email} disabled /></div>
          <div style={{ display: "flex", gap: 8 }}>
            <div className="field" style={{ flex: 1 }}><label htmlFor="fn">First name</label><input id="fn" value={firstName} onChange={(e) => setFirstName(e.target.value)} autoComplete="given-name" /></div>
            <div className="field" style={{ flex: 1 }}><label htmlFor="sn">Surname</label><input id="sn" value={surname} onChange={(e) => setSurname(e.target.value)} autoComplete="family-name" /></div>
          </div>
          <div className="field">
            <label htmlFor="pw">Password</label>
            <PasswordInput id="pw" autoComplete="new-password" value={password} onChange={setPassword} />
            <div className="hint" style={{ marginTop: 4 }}>At least {PASSWORD_MIN} characters, with a letter and a number.</div>
          </div>
          <div className="field">
            <label htmlFor="pw2">Confirm password</label>
            <PasswordInput id="pw2" autoComplete="new-password" value={confirm} onChange={setConfirm} />
          </div>
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", marginBottom: 10, fontSize: 13 }}>
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} style={{ marginTop: 3 }} />
            <span>I agree to the <a href="/terms" target="_blank" rel="noopener noreferrer">Terms of Service</a> and <a href="/privacy" target="_blank" rel="noopener noreferrer">Privacy Policy</a>.</span>
          </label>
          {err && <div className="err">{err}</div>}
          <button className="btn primary" type="submit" disabled={busy} style={{ width: "100%", marginTop: 6 }}>{busy ? "Creating…" : "Create account and open ProdBoard"}</button>
        </form>
        <div className="foot"><button className="btn ghost sm" onClick={() => { setErr(""); setPhase("thanks"); }} disabled={busy}>Back</button></div>
      </>
    );
  }

  const thanks = answered === "completed"
    ? `Update shared. The task is marked completed and ${info.requesterName} will confirm it.`
    : answered === "blocked"
      ? `Update shared. Your blocker has been added to the task and ${info.requesterName} has been told.`
      : `Update shared. Your update has been added to the task history and ${info.requesterName} has been told.`;

  return (
    <>
      <h1>Thank you</h1>
      {summary}
      <div className="banner-ok">{thanks}</div>
      {phase === "thanks" && offer ? (
        <div style={{ marginTop: 16 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Want to track and manage your tasks on ProdBoard?</div>
          <div className="hint" style={{ marginBottom: 10 }}>See everything assigned to you, post updates and mark tasks done yourself. It takes under a minute.</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button className="btn primary" onClick={() => { setErr(""); setPhase("onboard"); }} disabled={busy}>Yes, set me up</button>
            <button className="btn ghost" onClick={notNow} disabled={busy}>Not now</button>
          </div>
        </div>
      ) : (
        <div className="hint" style={{ marginTop: 12 }}>You can close this page.{!offer && phase === "thanks" ? <> Already on ProdBoard? <Link href="/login">Sign in</Link>.</> : null}</div>
      )}
    </>
  );
}

export default function UpdateRequestPage() {
  return (
    <div className="authwrap">
      <div className="authcard">
        <div className="brandrow">
          <Link href="/" className="logo" style={{ textDecoration: "none", color: "inherit" }} aria-label="ProdBoard home">
            <BrandLogo height={30} sub="Tech delivery visibility" />
          </Link>
        </div>
        <Suspense fallback={<div className="hint">Loading…</div>}>
          <UpdateFlow />
        </Suspense>
      </div>
    </div>
  );
}
