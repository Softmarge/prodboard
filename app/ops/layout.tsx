import type { Metadata } from "next";
import "./ops.css";
import { currentOwner } from "@/lib/ops/api";
import OpsHeader from "./_components/OpsHeader";

export const metadata: Metadata = {
  title: "ProdBoard Ops",
  robots: { index: false, follow: false },
};

export default async function OpsLayout({ children }: { children: React.ReactNode }) {
  const owner = await currentOwner();
  return (
    <div className="ops">
      {owner ? <OpsHeader email={owner.email} /> : null}
      <main className="ops-main">{children}</main>
    </div>
  );
}
