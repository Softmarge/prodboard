"use client";

import { useParams } from "next/navigation";
import { useEffect, useState } from "react";

type Detail = {
  id: string; name: string; createdAt: string; status: string;
  members: number; activeMembers7: number; activeMembers30: number;
  admins: { name: string; email: string }[];
  products: number;
  tasksByStatus: Record<string, number>;
  invites: { sent: number; accepted: number };
  updateRequests: number;
  settings: { emailClassification: string; allowedDomainsSet: boolean; requestUpdateByEmail: boolean };
  deletion: { requestedAt: string | null; scheduledFor: string | null };
  exportHistory: { byName: string; source: string; at: string }[];
  deletionHistory: { source: string; requestedByName: string; requestedAt: string | null; scheduledFor: string | null; cancelledAt: string | null; completedAt: string | null }[];
};

const STATUS_ORDER = ["NOT_STARTED", "IN_PROGRESS", "BLOCKED", "IN_REVIEW", "COMPLETE"];

export default function OrgDetailPage() {
  const params = useParams();
  const id = String(params.id || "");
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    (async () => {
      try {
        const r = await fetch(`/api/ops/orgs/${id}`);
        if (r.status === 401) { window.location.href = "/ops/login"; return; }
        const data = await r.json().catch(() => ({}));
        if (r.ok) setD(data); else setErr(data.error || "Could not load.");
      } catch { setErr("Could not load."); }
    })();
  }, [id]);

  if (err) return <><p><a href="/ops/orgs">← Organisations</a></p><div className="err">{err}</div></>;
  if (!d) return <><p><a href="/ops/orgs">← Organisations</a></p><p className="muted">Loading…</p></>;

  return (
    <>
      <p style={{ marginTop: 0 }}><a href="/ops/orgs">← Organisations</a></p>
      <h1>{d.name} {d.status === "PENDING_DELETION" ? <span className="pill del">pending deletion</span> : null}</h1>
      <p className="muted" style={{ fontSize: 13, marginTop: -8 }}>Created {new Date(d.createdAt).toLocaleDateString()}</p>

      <h2>Members</h2>
      <div className="tiles">
        <div className="tile"><div className="k">Total</div><div className="v">{d.members}</div></div>
        <div className="tile"><div className="k">Active 7d</div><div className="v">{d.activeMembers7}</div></div>
        <div className="tile"><div className="k">Active 30d</div><div className="v">{d.activeMembers30}</div></div>
        <div className="tile"><div className="k">Products</div><div className="v">{d.products}</div></div>
      </div>

      <h2>Tasks by status</h2>
      <div className="tiles">
        {STATUS_ORDER.map((s) => (
          <div className="tile" key={s}><div className="k">{s.replace(/_/g, " ").toLowerCase()}</div><div className="v">{d.tasksByStatus[s] ?? 0}</div></div>
        ))}
      </div>

      <h2>Engagement</h2>
      <div className="tiles">
        <div className="tile"><div className="k">Invites sent</div><div className="v">{d.invites.sent}</div></div>
        <div className="tile"><div className="k">Invites accepted</div><div className="v">{d.invites.accepted}</div></div>
        <div className="tile"><div className="k">Update requests</div><div className="v">{d.updateRequests}</div></div>
      </div>

      <h2>Admin contacts</h2>
      <div className="panel">
        {d.admins.length === 0 ? <span className="muted">No admins.</span> : d.admins.map((a) => (
          <div key={a.email} className="row" style={{ justifyContent: "space-between", borderBottom: "1px solid var(--line)", padding: "6px 0" }}>
            <span>{a.name}</span><a href={`mailto:${a.email}`}>{a.email}</a>
          </div>
        ))}
      </div>

      <h2>Org settings</h2>
      <div className="panel" style={{ fontSize: 14 }}>
        <div>Email classification: <b>{d.settings.emailClassification}</b></div>
        <div>Email-domain rule set: <b>{d.settings.allowedDomainsSet ? "yes" : "no"}</b></div>
        <div>Update-by-email: <b>{d.settings.requestUpdateByEmail ? "on" : "off"}</b></div>
      </div>

      <h2>Export and deletion history</h2>
      <div className="panel" style={{ fontSize: 13 }}>
        {d.exportHistory.length === 0 && d.deletionHistory.length === 0 ? (
          <span className="muted">No exports or deletion requests on record.</span>
        ) : (
          <>
            {d.exportHistory.map((e, i) => (
              <div key={`e${i}`} className="muted">Export by {e.byName} ({e.source}) - {new Date(e.at).toLocaleString()}</div>
            ))}
            {d.deletionHistory.map((x, i) => (
              <div key={`d${i}`}>
                Deletion {x.completedAt ? "completed" : x.cancelledAt ? "cancelled" : "requested"} by {x.requestedByName} ({x.source})
                {x.scheduledFor ? ` - scheduled ${new Date(x.scheduledFor).toLocaleDateString()}` : ""}
              </div>
            ))}
          </>
        )}
      </div>
      <p className="muted" style={{ fontSize: 12 }}>Country and payments arrive in Phase 2 and 3. Opening this page is recorded in the audit log.</p>
    </>
  );
}
