"use client";
import { useEffect } from "react";

// One keyboard and focus behaviour for every dialog, drawer and popover panel
// on the dashboard, without changing how each one opens, closes or guards
// unsaved input (WCAG 2.1.2, 2.4.3, 4.1.2).
//
// - Escape closes the top-most dialog by clicking its own close control, so the
//   dialog's existing close path runs (including any "Unsaved changes" guard).
//   The control is the element marked data-dialog-close, else the ✕ button
//   (aria-label="Close").
// - On open, focus moves into the dialog (an [autofocus] field, else the first
//   form field, else the first focusable control); Tab and Shift+Tab stay inside it.
// - On close, focus returns to the element that had it before the dialog opened.
// - A dialog with no accessible name is named by its first heading.

const DIALOG_SEL = '[role="dialog"],[role="alertdialog"]';
const FOCUSABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function visible(el: Element): boolean {
  const r = (el as HTMLElement).getBoundingClientRect();
  return r.width > 0 || r.height > 0;
}
function openDialogs(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(DIALOG_SEL)).filter(visible);
}
// The top-most dialog: highest z-index, then the latest in document order.
function topDialog(): HTMLElement | null {
  const list = openDialogs();
  if (!list.length) return null;
  let best = list[0];
  let bestZ = -Infinity;
  list.forEach((el, i) => {
    const holder = (el.closest(".confirmwrap") as HTMLElement) || el;
    const z = parseInt(getComputedStyle(holder).zIndex, 10);
    const score = (isNaN(z) ? 0 : z) * 10000 + i;
    if (score >= bestZ) { bestZ = score; best = el; }
  });
  return best;
}
function focusables(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => visible(el) && !el.closest("[inert]"));
}
let nameSeq = 0;
function ensureName(d: HTMLElement) {
  if (d.getAttribute("aria-label") || d.getAttribute("aria-labelledby")) return;
  const h = d.querySelector<HTMLElement>("h1,h2,h3");
  if (!h) return;
  if (!h.id) h.id = `dlg-title-${++nameSeq}`;
  d.setAttribute("aria-labelledby", h.id);
}
function initialFocus(d: HTMLElement) {
  if (d.contains(document.activeElement)) return;
  const auto = d.querySelector<HTMLElement>("[autofocus]");
  const field = focusables(d).find((el) => /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));
  const target = auto || field || focusables(d)[0] || d;
  if (target === d && !d.hasAttribute("tabindex")) d.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
}

export default function DialogManager() {
  useEffect(() => {
    const seen = new Set<HTMLElement>();
    const returnTo = new Map<HTMLElement, HTMLElement | null>();
    // The last control focused outside any dialog: the opener, even when the
    // dialog moved focus into itself (autoFocus) before we saw it open.
    let lastOutside: HTMLElement | null = null;
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && t !== document.body && !t.closest(DIALOG_SEL)) lastOutside = t;
    };

    const sync = () => {
      const now = openDialogs();
      // Newly opened.
      now.forEach((d) => {
        if (seen.has(d)) return;
        seen.add(d);
        const active = document.activeElement as HTMLElement | null;
        // If focus is already inside the new dialog, or was lost because the previous
        // dialog was swapped out (e.g. switching Org settings tabs), use the opener.
        const prev = !active || active === document.body || !active.isConnected || d.contains(active) ? lastOutside : active;
        returnTo.set(d, prev);
        ensureName(d);
        // Wait a frame so React has finished mounting the dialog's fields.
        requestAnimationFrame(() => { if (d.isConnected && d === topDialog()) initialFocus(d); });
      });
      // Closed.
      Array.from(seen).forEach((d) => {
        if (d.isConnected && visible(d)) return;
        seen.delete(d);
        const back = returnTo.get(d);
        returnTo.delete(d);
        requestAnimationFrame(() => {
          const top = topDialog();
          if (back && back.isConnected && (!top || top.contains(back))) back.focus({ preventScroll: true });
          else if (top) initialFocus(top);
        });
      });
    };

    const onKey = (e: KeyboardEvent) => {
      // A dialog with its own key handling (e.g. useFocusTrap in the delete
      // organisation flow) already acted: do not act twice.
      if (e.defaultPrevented) return;
      const d = topDialog();
      if (!d) return;
      if (e.key === "Escape") {
        // Let a native <select> close its own list first.
        if ((e.target as HTMLElement)?.tagName === "SELECT" && e.defaultPrevented) return;
        // The dialog's own close control; else the backdrop it sits on, whose
        // click handler is the same close path.
        const prev = d.previousElementSibling as HTMLElement | null;
        const closer =
          d.querySelector<HTMLElement>("[data-dialog-close]") ||
          d.querySelector<HTMLElement>('[aria-label="Close"]') ||
          (prev && prev.matches(".scrim,.hlscrim") ? prev : null) ||
          (d.parentElement && d.parentElement.matches(".confirmwrap,.pickwrap") ? d.parentElement : null);
        if (closer && !(closer as HTMLButtonElement).disabled) { e.preventDefault(); closer.click(); }
        return;
      }
      if (e.key === "Tab") {
        const f = focusables(d);
        if (!f.length) { e.preventDefault(); return; }
        const first = f[0], last = f[f.length - 1];
        const active = document.activeElement as HTMLElement | null;
        if (!active || !d.contains(active)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
        else if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
      }
    };

    const mo = new MutationObserver(sync);
    mo.observe(document.body, { childList: true, subtree: true });
    document.addEventListener("keydown", onKey);
    document.addEventListener("focusin", onFocusIn);
    sync();
    return () => { mo.disconnect(); document.removeEventListener("keydown", onKey); document.removeEventListener("focusin", onFocusIn); };
  }, []);
  return null;
}
