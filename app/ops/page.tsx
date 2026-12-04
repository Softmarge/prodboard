import { redirect } from "next/navigation";
import { currentOwner } from "@/lib/ops/api";
import { overview } from "@/lib/ops/metrics";

export const dynamic = "force-dynamic";

function Delta({ v }: { v: number | null }) {
  if (v === null) return null;
  const cls = v > 0 ? "d up" : v < 0 ? "d down" : "d";
  const sign = v > 0 ? "+" : "";
  return <div className={cls}>{sign}{v}% vs prev</div>;
}

function Tile({ k, v, delta }: { k: string; v: string | number; delta?: number | null }) {
  return (
    <div className="tile">
      <div className="k">{k}</div>
      <div className="v">{v}</div>
      {delta !== undefined ? <Delta v={delta} /> : null}
    </div>
  );
}

export default async function OpsOverview() {
  const owner = await currentOwner();
  if (!owner) redirect("/ops/login");
  const m = await overview();

  return (
    <>
      <h1>Overview</h1>
      <p className="muted" style={{ fontSize: 12, marginTop: -8 }}>As of {new Date(m.asOf).toLocaleString()}</p>

      <h2>Organisations</h2>
      <div className="tiles">
        <Tile k="Total" v={m.orgs.total} />
        <Tile k="Active (14d)" v={m.orgs.active} />
        <Tile k="Pending deletion" v={m.orgs.pendingDeletion} />
        <Tile k="Created (30d)" v={m.orgs.created30} delta={m.orgs.created30Change} />
      </div>

      <h2>Users</h2>
      <div className="tiles">
        <Tile k="Total" v={m.users.total} />
        <Tile k="Weekly active" v={m.users.wau} />
        <Tile k="Daily active" v={m.users.dau} />
      </div>

      <h2>Tasks</h2>
      <div className="tiles">
        <Tile k="Created (7d)" v={m.tasks.created7} delta={m.tasks.created7Change} />
        <Tile k="Updated (7d)" v={m.tasks.updated7} />
        <Tile k="Open now" v={m.tasks.open} />
        <Tile k="Blocked now" v={m.tasks.blocked} />
      </div>

      <h2>Activation and invites</h2>
      <div className="tiles">
        <Tile k="Activation rate" v={m.activation.rate === null ? "-" : `${m.activation.rate}%`} />
        <Tile k="New-org cohort (90d)" v={m.activation.cohort} />
        <Tile k="Invites sent (30d)" v={m.invites.sent30} />
        <Tile k="Invites accepted (30d)" v={m.invites.accepted30} />
      </div>
      <p className="muted" style={{ fontSize: 12, marginTop: 14 }}>
        Trend charts and location, email-delivery and security panels arrive in Phase 2 (they need daily snapshots and the system-health tables).
      </p>
    </>
  );
}
