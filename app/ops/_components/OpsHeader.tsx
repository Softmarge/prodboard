"use client";

import { usePathname } from "next/navigation";

const LINKS: [string, string][] = [
  ["/ops", "Overview"],
  ["/ops/orgs", "Organisations"],
  ["/ops/audit", "Audit log"],
  ["/ops/settings", "Settings"],
];

export default function OpsHeader({ email }: { email: string }) {
  const path = usePathname();
  async function signOut() {
    try { await fetch("/api/ops/auth/logout", { method: "POST" }); } catch {}
    window.location.href = "/ops/login";
  }
  return (
    <div className="ops-top">
      <div className="ops-brand">ProdBoard <span>Ops</span></div>
      <nav className="ops-nav">
        {LINKS.map(([href, label]) => {
          const on = href === "/ops" ? path === "/ops" : path.startsWith(href);
          return <a key={href} href={href} className={on ? "on" : ""}>{label}</a>;
        })}
      </nav>
      <span className="muted" style={{ fontSize: 13 }}>{email}</span>
      <button className="btn ghost" style={{ padding: "6px 12px" }} onClick={signOut}>Sign out</button>
    </div>
  );
}
