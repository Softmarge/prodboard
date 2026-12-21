"use client";
import { useEffect, useRef, useState } from "react";

// Dashboard navigation (UI-09). On a computer it is a column that opens fully or
// shrinks to a strip of icons; on a phone the same content slides out as a dialog.
export type NavKey = "mytasks" | "myreviews" | "myproducts" | "approvals" | "feedbacks" | "board" | "products" | "sheet" | "groups" | "report" | "activity" | "settings";
export type NavItem = { key: NavKey; label: string; href?: string; count?: number; current?: boolean; onSelect: () => void };
export type NavSection = { label: string; items: NavItem[] };

const PATHS: Record<NavKey, string> = {
  mytasks: "M9 11l3 3 8-8M20 12v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h10",
  myreviews: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  myproducts: "M12 3l2.7 5.6 6.1.8-4.5 4.2 1.1 6.1L12 16.8l-5.4 2.9 1.1-6.1L3.2 9.4l6.1-.8z",
  approvals: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM9 12l2 2 4-4",
  feedbacks: "M21 12a8 8 0 0 1-8 8H4l2-3a8 8 0 1 1 15-5zM9.5 12l2 2 4-4",
  board: "M4 4h4v16H4zM10 4h4v10h-4zM16 4h4v13h-4z",
  products: "M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9",
  sheet: "M4 4h16v16H4zM4 10h16M4 15h16M10 4v16",
  groups: "M4 5a1 1 0 0 1 1-1h4l2 3h8a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z",
  report: "M5 20V11M12 20V4M19 20v-6",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  settings: "M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4",
};
function Icon({ d }: { d: string }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

function Item({ item, onDone }: { item: NavItem; onDone?: () => void }) {
  const inside = (
    <>
      <Icon d={PATHS[item.key]} />
      <span className="navtext">{item.label}</span>
      {item.count ? <span className="navcount tnum"><span className="sr-only">, </span>{item.count}</span> : null}
    </>
  );
  const tip = item.count ? `${item.label} (${item.count})` : item.label;
  if (!item.href) return <button type="button" className="navitem" data-tip={tip} onClick={() => { onDone?.(); item.onSelect(); }}>{inside}</button>;
  return (
    <a className="navitem" href={item.href} data-tip={tip} aria-current={item.current ? "page" : undefined}
      onClick={(e) => {
        // Let the browser open a new tab or window when asked to.
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        e.preventDefault(); onDone?.(); item.onSelect();
      }}>{inside}</a>
  );
}

function Body({ id, sections, settings, foot, onDone }: { id: string; sections: NavSection[]; settings?: NavItem; foot: React.ReactNode; onDone?: () => void }) {
  return (
    <>
      <nav className="navscroll" aria-label="Main">
        {sections.filter((s) => s.items.length).map((s, i) => (
          <div className="navsection" key={s.label}>
            <h2 id={`${id}-s${i}`}>{s.label}</h2>
            <ul aria-labelledby={`${id}-s${i}`}>{s.items.map((it) => <li key={it.key}><Item item={it} onDone={onDone} /></li>)}</ul>
          </div>
        ))}
      </nav>
      <div className="navfoot">
        {settings ? <Item item={settings} onDone={onDone} /> : null}
        {foot}
      </div>
    </>
  );
}

// A name beside each icon in the strip, on hover or keyboard focus. It stays while
// the pointer is on it, and Escape hides it (WCAG 1.4.13).
function useTip(on: boolean) {
  const [tip, setTip] = useState<{ text: string; top: number; left: number } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => { if (!on) setTip(null); }, [on]);
  useEffect(() => {
    if (!tip) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setTip(null); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [tip]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = (target: EventTarget) => {
    const el = on ? (target as HTMLElement).closest<HTMLElement>("[data-tip]") : null;
    if (!el) return;
    clearTimeout(timer.current);
    const r = el.getBoundingClientRect();
    setTip({ text: el.dataset.tip || "", top: r.top + r.height / 2, left: r.right + 2 });
  };
  const hide = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setTip(null), 120); };
  return {
    handlers: {
      onMouseOver: (e: React.MouseEvent) => show(e.target),
      onMouseLeave: hide,
      onFocus: (e: React.FocusEvent) => { if ((e.target as HTMLElement).matches(":focus-visible")) show(e.target); },
      onBlur: hide,
    },
    node: tip ? <div className="navtip" aria-hidden="true" style={{ top: tip.top, left: tip.left }} onMouseEnter={() => clearTimeout(timer.current)} onMouseLeave={hide}>{tip.text}</div> : null,
  };
}

type Shared = { logo: React.ReactNode; sections: NavSection[]; settings?: NavItem; foot: React.ReactNode };

export function Sidebar({ open, onToggle, logo, sections, settings, foot }: Shared & { open: boolean; onToggle: () => void }) {
  const tip = useTip(!open);
  const label = open ? "Collapse sidebar" : "Expand sidebar";
  return (
    <div className={`sidebar${open ? " open" : ""}`} id="sidebar" {...tip.handlers}>
      <div className="navhead">
        {logo}
        <button type="button" className="navtoggle" onClick={onToggle} aria-expanded={open} aria-controls="sidebar" aria-label={label} data-tip={label}>
          <Icon d="M4 5h16v14H4zM9 5v14" />
        </button>
      </div>
      <Body id="nav" sections={sections} settings={settings} foot={foot} />
      {tip.node}
    </div>
  );
}

// Phones: opened by the header's menu button. DialogManager gives it Escape,
// focus in, focus trap and focus return.
export function SidebarPanel({ onClose, logo, sections, settings, foot }: Shared & { onClose: () => void }) {
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="navpanel" id="navpanel" role="dialog" aria-modal="true" aria-label="Menu">
        <div className="navhead">{logo}<button type="button" className="iconbtn" aria-label="Close" onClick={onClose}>✕</button></div>
        <Body id="navp" sections={sections} settings={settings} foot={foot} onDone={onClose} />
      </div>
    </>
  );
}
