"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Product, Task, effectiveStatus, fmtDate, statusMeta } from "./helpers";
import { searchWork } from "./search";

// The app-wide search dialog. Arrow keys move through results while the cursor
// stays in the box (WAI-ARIA combobox). DialogManager adds Escape and focus return.
export default function SearchPanel({ tasks, products, onTask, onProduct, onClose }: { tasks: Task[]; products: Product[]; onTask: (id: string) => void; onProduct: (id: string) => void; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const r = useMemo(() => searchWork(q, tasks, products), [q, tasks, products]);
  const names = useMemo(() => new Map(products.map((p) => [p.id, p.name])), [products]);
  const total = r.products.length + r.tasks.length;
  const found = r.productTotal + r.taskTotal;
  const active = Math.min(at, total - 1);
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }); }, [active, q]);

  const open = (i: number) => {
    if (i < 0 || i >= total) return;
    onClose();
    if (i < r.products.length) onProduct(r.products[i].id); else onTask(r.tasks[i - r.products.length].id);
  };
  function onKey(e: React.KeyboardEvent) {
    // Enter and arrows also drive input methods that compose characters.
    if (e.nativeEvent.isComposing || !total) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setAt((active + 1) % total); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setAt((active - 1 + total) % total); }
    else if (e.key === "Enter") { e.preventDefault(); open(active); }
  }
  const option = (i: number, id: string, title: string, meta: React.ReactNode) => (
    <div key={id} id={`srch-${i}`} role="option" aria-selected={i === active} className="srchopt" onMouseMove={() => { if (i !== active) setAt(i); }} onClick={() => open(i)}>
      <span className="srchtitle">{title}</span><span className="srchmeta">{meta}</span>
    </div>
  );
  const message = !q.trim() ? "Find any task or product you have access to. You can search by title, owner, product, service request or blocker."
    : !found ? `Nothing matches “${q.trim()}”. Check the spelling or try fewer words.`
    : found > total ? `Showing the best ${total} of ${found} results. Add a word to narrow them.`
    : `${found} result${found === 1 ? "" : "s"}`;

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="srch" role="dialog" aria-modal="true" aria-label="Search">
        <div className="srchhead">
          <input type="text" autoFocus role="combobox" aria-label="Search tasks and products" aria-expanded={total > 0} aria-controls="srch-list" aria-autocomplete="list" aria-activedescendant={total ? `srch-${active}` : undefined}
            autoComplete="off" spellCheck={false} placeholder="Search tasks and products" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} onKeyDown={onKey} />
          <button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>✕</button>
        </div>
        <div className="srchlist" id="srch-list" role="listbox" aria-label="Results" ref={list} hidden={!total}>
          {r.products.length ? <div role="group" aria-labelledby="srch-p"><div className="srchgroup" id="srch-p">Products</div>
            {r.products.map((p, i) => option(i, p.id, p.name, <>{p.decommissioned ? "Decommissioned" : p.type || "Product"}{p.pm ? ` · ${p.pm}` : ""}</>))}</div> : null}
          {r.tasks.length ? <div role="group" aria-labelledby="srch-t"><div className="srchgroup" id="srch-t">Tasks</div>
            {r.tasks.map((t, k) => {
              const e = effectiveStatus(t, null, []);
              return option(k + r.products.length, t.id, t.title, <>
                <span className={`chip ${statusMeta(e.status).cls}`}><span className="dot" />{statusMeta(e.status).label}</span>
                {e.overdue ? <span className="chip ov"><span className="dot" />Overdue</span> : null}
                {t.productId && names.get(t.productId) ? <span>{names.get(t.productId)}</span> : null}
                <span>{t.owner || "No owner"}</span>
                {t.dueDate ? <span>Due {fmtDate(t.dueDate)}</span> : null}
              </>);
            })}</div> : null}
        </div>
        <div className="srchfoot" role="status">{message}</div>
      </div>
    </>
  );
}
