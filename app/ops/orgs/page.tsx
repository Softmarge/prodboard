"use client";

import { useCallback, useEffect, useState } from "react";

type Row = {
  id: string; name: string; createdAt: string; status: string;
  members: number; activeMembers7: number; openTasks: number; tasksUpdated7: number;
  lastActivityAt: string | null; daysSinceActivity: number | null; churnRisk: boolean;
};

const COLS: [keyof Row, string][] = [
  ["name", "Organisation"], ["members", "Members"], ["activeMembers7", "Active 7d"],
  ["openTasks", "Open"], ["tasksUpdated7", "Updated 7d"], ["daysSinceActivity", "Idle (days)"], ["createdAt", "Created"],
];

export default function OpsOrgs() {
  const [rows, setRows] = useState<Row[]>([]);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState("");
  const [sort, setSort] = useState("lastActivityAt");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    setLoading(true); setErr("");
    try {
      const u = new URLSearchParams({ sort, dir });
      if (q) u.set("q", q);
      if (status) u.set("status", status);
      const r = await fetch(`/api/ops/orgs?${u.toString()}`);
      if (r.status === 401) { window.location.href = "/ops/login"; return; }
      const d = await r.json().catch(() => ({}));
      if (r.ok) setRows(d.rows || []); else setErr(d.error || "Could not load.");
    } catch { setErr("Could not load."); } finally { setLoading(false); }
  }, [q, status, sort, dir]);
  useEffect(() => { load(); }, [load]);

  function setSortCol(col: keyof Row) {
    if (sort === col) setDir(dir === "asc" ? "desc" : "asc");
    else { setSort(col as string); setDir("desc"); }
  }

  return (
    <>
      <h1>Organisations</h1>
      <div className="row" style={{ marginBottom: 12 }}>
        <input placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="PENDING_DELETION">Pending deletion</option>
        </select>
        <span className="muted" style={{ fontSize: 13 }}>{rows.length} shown</span>
      </div>
      {err && <div className="err">{err}</div>}
      <div className="panel" style={{ overflowX: "auto", padding: 0 }}>
        <table>
          <thead>
            <tr>
              {COLS.map(([k, label]) => (
                <th key={k} onClick={() => setSortCol(k)}>{label}{sort === k ? (dir === "asc" ? " ▲" : " ▼") : ""}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={COLS.length} className="muted">Loading…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={COLS.length} className="muted">No organisations.</td></tr>
            ) : rows.map((r) => (
              <tr key={r.id} style={{ cursor: "pointer" }} onClick={() => { window.location.href = `/ops/orgs/${r.id}`; }}>
                <td>
                  {r.name}
                  {r.status === "PENDING_DELETION" ? <span className="pill del" style={{ marginLeft: 6 }}>deletion</span> : null}
                  {r.churnRisk && r.status !== "PENDING_DELETION" ? <span className="pill risk" style={{ marginLeft: 6 }}>churn risk</span> : null}
                </td>
                <td>{r.members}</td>
                <td>{r.activeMembers7}</td>
                <td>{r.openTasks}</td>
                <td>{r.tasksUpdated7}</td>
                <td>{r.daysSinceActivity === null ? "-" : r.daysSinceActivity}</td>
                <td>{new Date(r.createdAt).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted" style={{ fontSize: 12 }}>Country, plan and payment columns arrive in Phase 2 and 3.</p>
    </>
  );
}
