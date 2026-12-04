"use client";

import { useState } from "react";
import { When, useDaysLeft, daysText, ExportButton, CancelDeletionDialog } from "./orgDeletionClient";

// Shown instead of the dashboard to every member while the organisation is
// pending deletion (FRD 5.3 and 5.4). Admins also get export and cancel.
export default function OrgPendingDeletion(props: {
  orgName: string;
  scheduledFor: string; // ISO
  requestedAt: string | null; // ISO
  requestedByName: string | null;
  admins: string[]; // unlocked admins' display names
  isAdmin: boolean;
  supportEmail: string;
}) {
  const { orgName, scheduledFor, requestedAt, requestedByName, admins, isAdmin, supportEmail } = props;
  const left = useDaysLeft(scheduledFor);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [err, setErr] = useState("");

  async function signOut() {
    try { await fetch("/api/auth/logout", { method: "POST" }); } catch {}
    window.location.href = "/login";
  }

  const contact = admins.length
    ? <>Contact {admins.join(", ")} if you think this is a mistake.</>
    : <>Your organisation has no active admin, so contact CrestLedge at <a href={`mailto:${supportEmail}`}>{supportEmail}</a> if you think this is a mistake.</>;

  return (
    <div className="stagingblock">
      <div className="stagingblock-card" style={{ borderTopColor: "#dc2626", maxWidth: 500 }}>
        <div className="stagingblock-badge" style={{ background: "#dc2626" }}>Locked</div>
        <h1>{orgName} is scheduled for deletion</h1>
        {isAdmin ? (
          <>
            <div className="orgdel-banner" role="status">
              This organisation will be permanently deleted on <b><When iso={scheduledFor} /></b> ({daysText(left)}).
              {requestedByName ? <> Requested by {requestedByName}{requestedAt ? <> on <When iso={requestedAt} dayOnly /></> : null}.</> : null}
            </div>
            <p>The workspace is locked for everyone until then. You can download an export of all its data, or cancel the deletion to open it again.</p>
          </>
        ) : (
          <p>
            This workspace is scheduled for deletion on <b><When iso={scheduledFor} /></b> ({daysText(left)}). It is locked until then.
            {requestedByName ? <> {requestedByName}, an admin of your organisation, requested this.</> : <> Your organisation requested this.</>} {contact}
          </p>
        )}
        {err && <div className="err" role="alert" style={{ marginBottom: 12 }}>{err}</div>}
        <div className="orgdel-actions">
          {isAdmin && <ExportButton className="btn" onError={setErr} />}
          {isAdmin && <button type="button" className="btn primary" onClick={() => setCancelOpen(true)}>Cancel deletion</button>}
          <button type="button" className="btn" onClick={signOut}>Sign out</button>
        </div>
        {isAdmin && <div className="stagingblock-foot">Any admin can cancel until the deletion date. After that it cannot be undone.</div>}
      </div>
      {cancelOpen && <CancelDeletionDialog orgName={orgName} onClose={() => setCancelOpen(false)} onDone={() => window.location.reload()} />}
    </div>
  );
}
