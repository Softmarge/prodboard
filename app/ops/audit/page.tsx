"use client";

import { useCallback, useEffect, useState } from "react";
import StepUp from "../_components/StepUp";

type Row = { id: string; action: string; ownerEmail: string | null; targetType: string | null; targetId: string | null; reason: string | null; country: string | null; createdAt: string };

export default function OpsAudit() {
  const [rows, setRows] = useState<Row[]>([]);
  const [action, setAction] = useState("");
  const [nextBefore, setNextBefore] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [stepUp, setStepUp] = useState(false);

  const load = useCallback(async (before?: string | null) => {
    setLoading(true); setErr("");
    try {
      const u = new URLSearchParams({ take: "100" });
      if (action) u.set("action", action);
      if (before) u.set("before", before);
      const r = await fetch(`/api/ops/audit?${u.toString()}`);
      if (r.status === 401) { window.location.href = "/ops/login"; return; }
      const d = await r.json().catch(() => ({}));
      if (r.ok) {
        setRows((prev) => (before ? [...prev, ...d.rows] : d.rows));
        setNextBefore(d.nextBefore);
      } else setErr(d.error || "Could not load.");
    } catch { setErr("Could not load."); } finally { setLoading(false); }
  }, [action]);
  useEffect(() => { load(null); }, [load]);

  async function doExport() {
    const r = await fetch("/api/ops/audit/export");
    if (r.status === 401) {
      const d = await r.json().catch(() => ({}));
      if (d.stepUp) { setStepUp(true); return; }
      window.location.href = "/ops/login"; return;
    }
    if (!r.ok) { setErr("Export failed."); return; }
    const blob = await r.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = `ops-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a); a.click(); a.remove(); URL.revokeObjectURL(url);
  }

  return (
    <>
      {stepUp && <StepUp onDone={() => { setStepUp(false); doExport(); }} onCancel={() => setStepUp(false)} />}
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h1>Audit log</h1>
        <button className="btn ghost" onClick={doExport}>Export CSV</button>
      </div>
      <div className="row" style={{ marginBottom: 12 }}>
        <input placeholder="Filter by action (e.g. view_org)" value={action} onChange={(e) => setAction(e.target.value.trim())} />
      </div>
      {err && <div className="err">{err}</div>}
      <div className="panel" style={{ overflowX: "auto", padding: 0 }}>
        <table>
          <thead>
            <tr><th>When</th><th>Owner</th><th>Action</th><th>Target</th><th>Reason</th><th>Country</th></tr>
          </thead>
          <tbody>
            {rows.length === 0 && !loading ? (
              <tr><td colSpan={6} className="muted">No entries.</td></tr>
            ) : rows.map((r) => (
              <tr key={r.id}>
                <td>{new Date(r.createdAt).toLocaleString()}</td>
                <td>{r.ownerEmail || "-"}</td>
                <td>{r.action}</td>
                <td>{r.targetType ? `${r.targetType}:${r.targetId ?? ""}` : "-"}</td>
                <td>{r.reason || "-"}</td>
                <td>{r.country || "-"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="row" style={{ justifyContent: "center", marginTop: 12 }}>
        {loading ? <span className="muted">Loading…</span> : nextBefore ? <button className="btn ghost" onClick={() => load(nextBefore)}>Load older</button> : <span className="muted" style={{ fontSize: 12 }}>End of log</span>}
      </div>
    </>
  );
}
