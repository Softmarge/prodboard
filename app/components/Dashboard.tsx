"use client";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import BrandLogo from "./BrandLogo";
import { DangerZone } from "./DeleteOrganisation";
import DialogManager from "./DialogManager";
import SearchPanel from "./SearchPanel";
import { NavItem, NavKey, NavSection, Sidebar, SidebarPanel } from "./Sidebar";
import { MainView, ViewLink, buildQuery, parseQuery } from "./links";
import {
  Activity,
  BSORTS,
  EDIT_STATUSES,
  Effective,
  Group,
  Member,
  PTYPES,
  Product,
  Role,
  StatusKey,
  Task,
  addDaysYMD,
  downloadCSV,
  effectiveStatus,
  existsAsOf,
  fmtDate,
  fmtTs,
  historyNeeded,
  isoToYMD,
  lastUpdateFor,
  matchesStatus,
  mergeActivity,
  overdueAt,
  priorityOf,
  productDisplay,
  productOption,
  relTime,
  roleLabel,
  statusMeta,
  statusRank,
  todayYMD,
} from "./helpers";

type Me = { id: string; name: string; email: string; role: Role; viewAll?: boolean; capPm?: boolean; capOwner?: boolean; capReviewer?: boolean; leadTeamIds?: string[]; writeTeamIds?: string[] | null };
type HlPreset = { name: string; color: string };
type PresenceMember = { id: string; name: string; role: Role; lastSeenAt: string | null; online: boolean };

// Per-user task highlights, shared through context so deep card/row components
// can read a task's color and open the picker without prop drilling.
const HLContext = createContext<{ color: (id: string) => string | undefined; name: (id: string) => string; open: (id: string, e: React.MouseEvent) => void }>({ color: () => undefined, name: () => "", open: () => {} });
function useHl() { return useContext(HLContext); }
// Views with the search and filter controls. Links to other views leave filters out.
const FILTER_VIEWS: MainView[] = ["board", "sheet", "report", "mytasks", "myreviews", "approvals"];
// A multi-capability user acts under one "hat" at a time. The mode is a UI lens;
// the server still authorizes by the user's real capability.
type Mode = "pm" | "owner" | "reviewer" | "viewer";
const MODE_LABEL: Record<Mode, string> = { pm: "Manager", owner: "Task owner", reviewer: "Reviewer", viewer: "Viewer" };
type BoardView = "kanban" | "list" | "grid";
type Filters = { q: string; team: string; product: string; owner: string; sr: string; status: string; pm: string };
const EMPTY_FILTERS: Filters = { q: "", team: "", product: "", owner: "", sr: "", status: "", pm: "" };
// What a browser history entry remembers. It stays in this browser: the address
// itself carries only what buildQuery allows.
type Snapshot = { view: MainView; productBoardId: string | null; filters: Filters; asOf: string; range: { from: string; to: string }; mode: Mode };
const REAL: StatusKey[] = ["NOT_STARTED", "IN_PROGRESS", "BLOCKED", "IN_REVIEW", "COMPLETE"];

async function api(path: string, opts?: RequestInit) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  // 423: the organisation is now pending deletion. Reload so the server
  // renders the locked-workspace screen.
  if (res.status === 423) { window.location.reload(); throw new Error("This workspace is scheduled for deletion."); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}
function ls(key: string, def: string) {
  try { return localStorage.getItem(key) || def; } catch { return def; }
}
function lsSet(key: string, v: string) { try { localStorage.setItem(key, v); } catch {} }

function Chip({ status }: { status: string }) {
  const s = statusMeta(status);
  return <span className={`chip ${s.cls}`}><span className="dot" />{s.label}</span>;
}
// The real status, plus a separate Overdue tag when the task is late.
function StatusChips({ e }: { e: Effective }) {
  return <span className="chips"><Chip status={e.status} />{e.overdue ? <Chip status="OVERDUE" /> : null}</span>;
}
// Why a task is stuck: a flag in the Blocked colour, with ordinary text.
function BlockerNote({ text }: { text: string }) {
  return <span className="blockernote"><span className="flag" aria-hidden="true">⚑</span><span className="sr-only">Blocker: </span>{text}</span>;
}
function PrBadge({ t }: { t: Task }) {
  const p = priorityOf(t);
  return <span className={`prbadge p${p}`} title={`Priority level ${p}`}>P{p}</span>;
}

export default function Dashboard({ me }: { me: Me }) {
  const router = useRouter();
  const isAdmin = me.role === "ADMIN";
  const isLead = (me.leadTeamIds?.length ?? 0) > 0;
  // A user can hold several roles at once: their primary role plus any capability
  // flags a Lead PM granted. Each resolves to a "hat" they can act under.
  const canManage = isAdmin || me.role === "PM" || !!me.capPm;
  const canViewAllEff = isAdmin || me.role === "VIEWER" || !!me.viewAll;
  const hasViewerHat = me.role === "VIEWER" || !!me.viewAll; // explicit org read-only (admin acts in PM mode)
  const ownerCap = me.role === "TASK_OWNER" || !!me.capOwner;
  const reviewerCap = me.role === "REVIEWER" || !!me.capReviewer;
  const pmScoped = canManage && !isAdmin && !canViewAllEff; // a PM sees only their products
  // All the roles this user holds, for the header pill.
  const heldRoleLabels = isAdmin
    ? ["Admin"]
    : [roleLabel(me.role),
        me.capPm && me.role !== "PM" ? "Manager" : "",
        me.viewAll && me.role !== "VIEWER" ? "Viewer" : "",
        me.capOwner && me.role !== "TASK_OWNER" ? "Task owner" : "",
        me.capReviewer && me.role !== "REVIEWER" ? "Reviewer" : "",
      ].filter(Boolean);

  const [products, setProducts] = useState<Product[]>([]);
  const [pickable, setPickable] = useState<Product[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [loadedActivity, setLoadedActivity] = useState<Activity[]>([]);
  const [loadedFrom, setLoadedFrom] = useState<string | null>(null);
  const [older, setOlder] = useState<{ key: string; rows: Activity[]; limited: boolean }>({ key: "", rows: [], limited: false });
  const [teams, setTeams] = useState<string[]>([]);
  const [orgName, setOrgName] = useState("");
  const [loading, setLoading] = useState(true);

  const [view, setView] = useState<MainView>("board");
  const [boardView, setBoardView] = useState<BoardView>(() => ls("pdt_bview", "kanban") as BoardView);
  const [boardSort, setBoardSort] = useState<string>(() => ls("pdt_bsort", "priority"));
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [asOf, setAsOf] = useState("");
  const [range, setRange] = useState({ from: addDaysYMD(todayYMD(), -6), to: todayYMD() });

  // The dashboard opens with the latest activity only. A past day or report period
  // asks the server for the older entries it needs.
  const need = useMemo(() => historyNeeded({ loadedFrom, asOf: view === "activity" ? "" : asOf, report: view === "report" ? range : null }), [loadedFrom, asOf, view, range]);
  const needKey = need && need.from && need.to ? `${need.from}|${need.to}` : "";
  const olderReady = !needKey || older.key === needKey;
  const activity = useMemo(() => (needKey && older.key === needKey ? mergeActivity(loadedActivity, older.rows) : loadedActivity), [loadedActivity, older, needKey]);

  // products view
  const [productLayout, setProductLayout] = useState<"cards" | "list">(() => ls("pdt_plo", "cards") as "cards" | "list");
  const [productSort, setProductSort] = useState<string>(() => ls("pdt_psort", "name"));
  const [productQuery, setProductQuery] = useState("");
  const [showDecom, setShowDecom] = useState(false);
  const [detailProduct, setDetailProduct] = useState<string | null>(null);
  const [productBoardId, setProductBoardId] = useState<string | null>(null);
  const [pbView, setPbView] = useState<BoardView>(() => ls("pdt_pbview", "kanban") as BoardView);

  const [toast, setToast] = useState("");
  const [taskModal, setTaskModal] = useState<{ open: boolean; editing: Task | null; preProduct?: string | null; preStatus?: StatusKey; ownerCreate?: boolean }>({ open: false, editing: null });
  const [moveConfirm, setMoveConfirm] = useState<{ id: string; ns: StatusKey; title: string; from: StatusKey } | null>(null);
  const [moveBusy, setMoveBusy] = useState(false);
  const [decomConfirm, setDecomConfirm] = useState<string | null>(null);
  const [decomBusy, setDecomBusy] = useState(false);
  const [drawerTaskId, setDrawerTaskId] = useState<string | null>(null);
  const [prodCreateOpen, setProdCreateOpen] = useState(false);
  const [prodSettings, setProdSettings] = useState<string | null>(null);
  const [teamsOpen, setTeamsOpen] = useState(false);
  // Org settings is one tabbed screen for admins: General, Members, Invites, Feature alerts.
  const [orgTab, setOrgTab] = useState<OrgTab | null>(null);
  const [featureAlerts, setFeatureAlerts] = useState<{ id: string; title: string; body: string; linkUrl: string | null; linkLabel: string | null }[]>([]);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [taskImportOpen, setTaskImportOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [notifPrefsOpen, setNotifPrefsOpen] = useState(false);

  // Product groups: Main (all) vs a selected personal group. The selection is
  // remembered server-side so it reopens on next login.
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupMode, setGroupMode] = useState(false);
  const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
  const [groupsModalOpen, setGroupsModalOpen] = useState(false);
  const groupInit = useRef(false);

  // Highlights (private per user) + presence.
  const [highlights, setHighlights] = useState<Record<string, string>>({});
  const [hlPresets, setHlPresets] = useState<HlPreset[]>([{ name: "Focus", color: "#FDE047" }, { name: "Risk", color: "#F9A8D4" }]);
  const [hlMenu, setHlMenu] = useState<{ taskId: string; x: number; y: number } | null>(null);
  const [hlPresetsOpen, setHlPresetsOpen] = useState(false);
  const [presence, setPresence] = useState<PresenceMember[]>([]);
  const [presenceLoaded, setPresenceLoaded] = useState(false);
  const [presenceOpen, setPresenceOpen] = useState(false);

  // Owner persona: My tasks + claim-your-tasks reconciliation.
  const [claimable, setClaimable] = useState<{ id: string; title: string; owner: string; productId: string | null }[]>([]);
  const [chosenMode, setChosenMode] = useState<Mode>(() => (ls("pdt_mode", "") as Mode) || "pm");
  const [claimOpen, setClaimOpen] = useState(false);
  const [myTaskView, setMyTaskView] = useState<"list" | "grid">(() => ls("pdt_mtview", "list") as "list" | "grid");

  // Notifications.
  const [notifs, setNotifs] = useState<{ id: string; type: string; taskId: string | null; text: string; read: boolean; createdAt: string }[]>([]);
  const [notifUnread, setNotifUnread] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);

  const toastTimer = useRef<ReturnType<typeof setTimeout>>();
  const flash = useCallback((m: string) => {
    setToast(m); clearTimeout(toastTimer.current); toastTimer.current = setTimeout(() => setToast(""), Math.min(6000, Math.max(3000, m.length * 70)));
  }, []);

  useEffect(() => { try { const t = localStorage.getItem("pdt_theme"); if (t) document.documentElement.setAttribute("data-theme", t); } catch {} }, []);
  function toggleTheme() {
    const cur = document.documentElement.getAttribute("data-theme");
    const dark = cur ? cur === "dark" : matchMedia("(prefers-color-scheme:dark)").matches;
    const next = dark ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next); lsSet("pdt_theme", next); setToast((t) => t);
    setTick((x) => x + 1);
  }
  const [, setTick] = useState(0);
  // Which theme is showing, so the toggle can say what it switches to.
  const [darkNow, setDarkNow] = useState(false);
  useEffect(() => {
    const read = () => { const a = document.documentElement.getAttribute("data-theme"); setDarkNow(a ? a === "dark" : matchMedia("(prefers-color-scheme:dark)").matches); };
    read();
    const mo = new MutationObserver(read); mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, []);
  const [acctOpen, setAcctOpen] = useState(false);
  useEffect(() => {
    const app = document.querySelector<HTMLElement>(".app");
    const parts = [".stagingbar", ".brand", ".controls"].map((q) => document.querySelector<HTMLElement>(q)).filter(Boolean) as HTMLElement[];
    if (!app || !parts.length || typeof ResizeObserver === "undefined") return;
    const set = () => app.style.setProperty("--chrome", `${parts.reduce((h, el) => h + el.offsetHeight, 0)}px`);
    const ro = new ResizeObserver(set); parts.forEach((el) => ro.observe(el)); set();
    return () => ro.disconnect();
  }, []);

  const loadAll = useCallback(async () => {
    const d = await api("/api/bootstrap");
    setProducts(d.products); setPickable(d.pickableProducts || d.products); setTasks(d.tasks); setLoadedActivity(d.activity); setLoadedFrom(d.activityFrom || null); setTeams(d.teams);
    setGroups(d.groups || []);
    setHighlights(d.highlights || {});
    if (d.highlightPresets) setHlPresets(d.highlightPresets);
    if (d.organization) setOrgName(d.organization.name);
    api("/api/me/claimable").then((c) => setClaimable(c.tasks || [])).catch(() => {});
    // Initialize the Main/Groups selection once, from the remembered choice.
    if (!groupInit.current) {
      groupInit.current = true;
      if (d.activeGroupId) { setSelectedGroupId(d.activeGroupId); setGroupMode(true); }
    }
  }, []);
  // Reload through the scoped bootstrap so a PM never pulls data outside scope.
  const reloadWork = loadAll;
  const reloadProducts = loadAll;

  useEffect(() => {
    (async () => {
      try { await loadAll(); } catch (e) { flash((e as Error).message); } finally { setLoading(false); }
    })();
  }, [loadAll, flash]);

  useEffect(() => {
    if (!needKey) return;
    let live = true;
    const [from, to] = needKey.split("|");
    // The person's own midnight, so days match the dates they see.
    const q = new URLSearchParams({ from: new Date(from + "T00:00:00").toISOString(), to: new Date(to + "T23:59:59.999").toISOString() });
    api(`/api/history?${q}`)
      .then((r) => { if (live) setOlder({ key: needKey, rows: r.activity || [], limited: !!r.limited }); })
      .catch(() => { if (live) { setOlder({ key: needKey, rows: [], limited: true }); flash("Older history could not be loaded, so some past statuses may be missing"); } });
    return () => { live = false; };
  }, [needKey, loadedActivity, flash]);

  const loadFeatureAlerts = useCallback(async () => { try { const d = await api("/api/feature-alerts"); setFeatureAlerts(d.items || []); } catch {} }, []);
  useEffect(() => { loadFeatureAlerts(); }, [loadFeatureAlerts]);
  async function dismissFeatureAlert(id: string) {
    setFeatureAlerts((cur) => cur.filter((a) => a.id !== id)); // optimistic
    try { await api(`/api/feature-alerts/${id}/dismiss`, { method: "POST", body: JSON.stringify({}) }); } catch {}
  }

  const productById = useMemo(() => { const m: Record<string, Product> = {}; products.forEach((p) => (m[p.id] = p)); return m; }, [products]);

  // Active group drives a product-set lens over every task view. Null = Main.
  const activeGroup = useMemo(() => (groupMode && selectedGroupId ? groups.find((g) => g.id === selectedGroupId) || null : null), [groupMode, selectedGroupId, groups]);
  // A smart group gathers tasks by product, by owner (dynamic, so new tasks for
  // that owner appear automatically), and by individually pinned task id.
  const groupMatch = useMemo(() => {
    if (!activeGroup) return null;
    const prods = new Set(activeGroup.productIds || []);
    const owners = new Set((activeGroup.ownerNames || []).map(nn));
    const tids = new Set(activeGroup.taskIds || []);
    return (t: Task) => (!!t.productId && prods.has(t.productId)) || (!!t.owner && owners.has(nn(t.owner))) || tids.has(t.id);
  }, [activeGroup]);
  const scopedTasks = useMemo(() => (groupMatch ? tasks.filter(groupMatch) : tasks), [tasks, groupMatch]);
  // Products in scope: those explicitly in the group plus any the scoped tasks belong to.
  const scopedProducts = useMemo(() => {
    if (!activeGroup) return products;
    const s = new Set(activeGroup.productIds || []);
    scopedTasks.forEach((t) => { if (t.productId) s.add(t.productId); });
    return products.filter((p) => s.has(p.id));
  }, [products, activeGroup, scopedTasks]);
  const scopedActivity = useMemo(() => {
    if (!activeGroup) return activity;
    const ids = new Set(scopedTasks.map((t) => t.id));
    return activity.filter((a) => a.taskId && ids.has(a.taskId));
  }, [activity, activeGroup, scopedTasks]);
  // How many tasks each group currently matches, for the pill badges.
  const groupCounts = useMemo(() => {
    const m: Record<string, number> = {};
    for (const g of groups) {
      const prods = new Set(g.productIds || []);
      const owners = new Set((g.ownerNames || []).map(nn));
      const tids = new Set(g.taskIds || []);
      m[g.id] = tasks.filter((t) => (!!t.productId && prods.has(t.productId)) || (!!t.owner && owners.has(nn(t.owner))) || tids.has(t.id)).length;
    }
    return m;
  }, [groups, tasks]);

  // If the selected group vanished (deleted, or not ours), fall back to Main.
  useEffect(() => {
    if (selectedGroupId && !groups.some((g) => g.id === selectedGroupId)) { setSelectedGroupId(null); setGroupMode(false); }
  }, [groups, selectedGroupId]);

  const persistActive = useCallback((id: string | null) => { api("/api/me/active-group", { method: "PATCH", body: JSON.stringify({ groupId: id }) }).catch(() => {}); }, []);
  const clearProductFilter = () => setFilters((f) => ({ ...f, product: "" }));
  function selectMain() { setGroupMode(false); clearProductFilter(); persistActive(null); }
  function selectGroups() {
    const id = selectedGroupId || groups[0]?.id || null;
    if (!id) { setGroupMode(true); setGroupsModalOpen(true); return; }
    setGroupMode(true); setSelectedGroupId(id); clearProductFilter(); persistActive(id);
  }
  function pickGroup(id: string) { setGroupMode(true); setSelectedGroupId(id); clearProductFilter(); persistActive(id); }
  function activateGroup(id: string) { setGroupMode(true); setSelectedGroupId(id); clearProductFilter(); persistActive(id); }

  // Highlights: optimistic set/clear, saved per user.
  const setHighlight = useCallback((taskId: string, color: string | null) => {
    setHighlights((prev) => { const n = { ...prev }; if (color) n[taskId] = color; else delete n[taskId]; return n; });
    api("/api/highlights", { method: "POST", body: JSON.stringify({ taskId, color }) }).catch(() => {});
  }, []);
  const hlCtx = useMemo(() => ({ color: (id: string) => highlights[id], name: (id: string) => hlPresets.find((p) => p.color.toLowerCase() === (highlights[id] || "").toLowerCase())?.name || "", open: (id: string, e: React.MouseEvent) => setHlMenu({ taskId: id, x: e.clientX, y: e.clientY }) }), [highlights, hlPresets]);

  // Presence: heartbeat and roster refresh on an interval.
  useEffect(() => {
    let live = true;
    const beat = () => { api("/api/presence", { method: "POST" }).catch(() => {}); };
    const refresh = async () => { try { const d = await api("/api/presence"); if (live) setPresence(d.members || []); } catch {} finally { if (live) setPresenceLoaded(true); } };
    beat(); refresh();
    const b = setInterval(beat, 60000);
    const r = setInterval(refresh, 30000);
    return () => { live = false; clearInterval(b); clearInterval(r); };
  }, []);
  // Lock detection: if this account gets locked, an authenticated ping returns
  // 403 { locked }; reload so the server renders the locked screen. The same
  // poll picks up an organisation pending deletion (423).
  useEffect(() => {
    const check = async () => {
      try {
        const r = await fetch("/api/me/ping", { cache: "no-store" });
        if (r.status === 403) { const d = await r.json().catch(() => ({})); if (d && d.locked) window.location.reload(); }
        // 423: organisation pending deletion. 401: account gone. Either way the
        // server-rendered page shows the right screen.
        if (r.status === 423 || r.status === 401) window.location.reload();
      } catch {}
    };
    const t = setInterval(check, 15000);
    return () => clearInterval(t);
  }, []);
  const onlineCount = presence.filter((m) => m.online).length;
  const lastActivity = activity[0] || null;

  // Notifications: poll, mark read, open.
  const loadNotifs = useCallback(async () => { try { const d = await api("/api/notifications"); setNotifs(d.items || []); setNotifUnread(d.unread || 0); } catch {} }, []);
  useEffect(() => { loadNotifs(); const t = setInterval(loadNotifs, 30000); return () => clearInterval(t); }, [loadNotifs]);
  async function markAllNotifs() { setNotifUnread(0); setNotifs((n) => n.map((x) => ({ ...x, read: true }))); try { await api("/api/notifications", { method: "POST", body: JSON.stringify({}) }); } catch {} }
  function openNotif(n: { id: string; taskId: string | null; read: boolean }) {
    if (!n.read) { setNotifs((cur) => cur.map((x) => (x.id === n.id ? { ...x, read: true } : x))); setNotifUnread((u) => Math.max(0, u - 1)); api("/api/notifications", { method: "POST", body: JSON.stringify({ id: n.id }) }).catch(() => {}); }
    setNotifOpen(false);
    if (n.taskId) setDrawerTaskId(n.taskId);
  }
  const people = useMemo(() => { const s = new Set<string>(); scopedTasks.forEach((t) => t.owner && s.add(t.owner)); scopedProducts.forEach((p) => p.pm && s.add(p.pm)); return Array.from(s).sort(); }, [scopedTasks, scopedProducts]);
  const srList = useMemo(() => { const s = new Set<string>(); scopedTasks.forEach((t) => t.serviceRequest && s.add(t.serviceRequest)); return Array.from(s).sort(); }, [scopedTasks]);
  const pmList = useMemo(() => { const s = new Set<string>(); scopedProducts.forEach((p) => p.pm && s.add(p.pm)); return Array.from(s).sort(); }, [scopedProducts]);
  // Owner names that resolve to a real account (a member, or an owner label already linked).
  const registeredOwners = useMemo(() => {
    const s = new Set<string>();
    presence.forEach((m) => s.add(m.name.trim().toLowerCase()));
    tasks.forEach((t) => { if (t.ownerUserId && t.owner) s.add(t.owner.trim().toLowerCase()); });
    return s;
  }, [presence, tasks]);
  const myProducts = useMemo(() => scopedProducts.filter((p) => (p.pm || "").trim().toLowerCase() === me.name.trim().toLowerCase()), [scopedProducts, me.name]);
  const myOwnedTasks = useMemo(() => tasks.filter((t) => t.ownerUserId === me.id), [tasks, me.id]);
  const ownsTasks = myOwnedTasks.length > 0;
  const myReviewedTasks = useMemo(() => tasks.filter((t) => t.reviewerUserId === me.id), [tasks, me.id]);
  const reviewsTasks = myReviewedTasks.length > 0;

  // The hats this user holds. A user with more than one gets a mode switcher and
  // acts under one hat at a time (do owner work in Task owner mode, confirm in PM
  // mode). Default order is the priority order below: PM, Task owner, Reviewer, Viewer.
  const hats = useMemo<Mode[]>(() => {
    const h: Mode[] = [];
    if (canManage) h.push("pm");
    if (ownsTasks || claimable.length > 0 || ownerCap) h.push("owner");
    if (reviewsTasks || reviewerCap) h.push("reviewer");
    if (hasViewerHat) h.push("viewer");
    return h.length ? h : ["viewer"];
  }, [canManage, ownerCap, reviewerCap, hasViewerHat, ownsTasks, reviewsTasks, claimable.length]);
  // The active mode: the chosen one if the user still holds that hat, else the
  // strongest available. Derived so a remembered choice reappears once its hat loads.
  const mode: Mode = hats.includes(chosenMode) ? chosenMode : hats[0];
  // Effective capability under the current mode (the server still checks the real one).
  const canWrite = mode === "pm";
  // Team-scoped write rights (the server enforces the same rule): a manager may
  // change only work in their own teams; null means every team (admin).
  const writeSet = useMemo(() => (me.writeTeamIds ? new Set(me.writeTeamIds) : null), [me.writeTeamIds]);
  const productWritable = useCallback((p?: Product | null) => {
    if (!canWrite || !p) return false;
    return !writeSet || (!!p.teamId && writeSet.has(p.teamId));
  }, [canWrite, writeSet]);
  const taskWritable = useCallback((t?: Task | null) => {
    if (!canWrite || !t) return false;
    if (!writeSet) return true;
    const team = t.teamId ?? (t.productId ? productById[t.productId]?.teamId : null);
    return !!team && writeSet.has(team);
  }, [canWrite, writeSet, productById]);
  const ownerActing = mode === "owner";
  const reviewerActing = mode === "reviewer";
  const canOwnerCreate = ownerActing || reviewerActing; // owners/reviewers may create tasks they own
  // Products the current user already works on (owns or reviews a task on): creating
  // on one of these goes live, on anything else it needs PM approval.
  const involvedProductIds = useMemo(() => new Set(tasks.filter((t) => t.ownerUserId === me.id || t.reviewerUserId === me.id).map((t) => t.productId).filter(Boolean) as string[]), [tasks, me.id]);
  const pendingForMe = useMemo(() => scopedTasks.filter((t) => t.pending), [scopedTasks]);
  function pickMode(m: Mode) {
    setChosenMode(m); lsSet("pdt_mode", m);
    if (m === "owner") setFilters((f) => (f.owner ? { ...f, owner: "" } : f));
    setProductBoardId(null);
    setView(m === "owner" ? "mytasks" : m === "reviewer" ? "myreviews" : "board");
  }

  // Tabs follow the active mode: PM mode shows the management tabs and To
  // confirm; Viewer mode the org-wide read-only tabs; Task owner mode just My tasks.
  const tabsFor = useCallback((m: Mode): [MainView, string][] => {
    if (m === "owner") return [["mytasks", "My tasks"]];
    if (m === "reviewer") return [["myreviews", "My reviews"]];
    if (m === "viewer") return [["board", "Board"], ["products", "Products"], ["report", "Weekly report"], ["sheet", "Sheet"]];
    // pm mode
    const base: [MainView, string][] = pmScoped
      ? [["board", "My board"], ["myproducts", "My products"], ["activity", "My activity"]]
      : [["board", "Board"], ["myproducts", "My products"], ["products", "Products"], ["sheet", "Sheet"], ["report", "Weekly report"], ["activity", "Activity"]];
    if (pendingForMe.length) base.push(["approvals", "Approvals"]);
    base.push(["feedbacks", "To confirm"]);
    return base;
  }, [pmScoped, pendingForMe.length]);
  const tabDefs = useMemo(() => tabsFor(mode), [tabsFor, mode]);
  // Keep the active tab valid when the mode (and so the tab set) changes.
  useEffect(() => {
    if (tabDefs.length && !tabDefs.some(([v]) => v === view)) setView(tabDefs[0][0]);
  }, [tabDefs, view]);
  const teamOptions = useMemo(() => { const s = new Set<string>(); teams.forEach((t) => s.add(t)); tasks.forEach((t) => t.team && s.add(t.team)); return Array.from(s); }, [teams, tasks]);

  const dispName = useCallback((id: string | null) => productDisplay(id ? productById[id] : null), [productById]);

  const visible = useMemo(() => {
    let arr = scopedTasks;
    if (asOf) arr = arr.filter((t) => existsAsOf(t, asOf));
    return arr.filter((t) => {
      if (filters.team && t.team !== filters.team) return false;
      if (filters.product && t.productId !== filters.product) return false;
      if (filters.owner && t.owner !== filters.owner) return false;
      if (filters.sr && (t.serviceRequest || "") !== filters.sr) return false;
      if (filters.pm) { const p = t.productId ? productById[t.productId] : null; if ((p?.pm || "") !== filters.pm) return false; }
      if (filters.status && !matchesStatus(effectiveStatus(t, asOf || null, activity), filters.status)) return false;
      if (filters.q) {
        const h = `${t.title} ${t.owner} ${dispName(t.productId)} ${t.serviceRequest || ""} ${t.blocker || ""}`.toLowerCase();
        if (!h.includes(filters.q.toLowerCase())) return false;
      }
      return true;
    });
  }, [scopedTasks, filters, asOf, activity, dispName]);

  // Filters in use, each shown as a removable tag and counted on the Filters button.
  const activeFilters: [string, string, () => void][] = (["team", "product", "owner", "sr", "pm", "status"] as const).filter((k) => !!filters[k]).map((k) => {
    const v = filters[k];
    const label = k === "team" ? `Team: ${v}`
      : k === "product" ? `Product: ${dispName(v)}`
      : k === "owner" ? `Owner: ${v}`
      : k === "sr" ? `Request: ${v}`
      : k === "pm" ? `Manager: ${v}`
      : `Status: ${statusMeta(v).label}`;
    return [k, label, () => setFilters((f) => ({ ...f, [k]: "" }))];
  });
  if (asOf) activeFilters.push(["asof", `As of ${fmtDate(asOf + "T12:00:00")}`, () => setAsOf("")]);

  const cmpTasks = useCallback((a: Task, b: Task) => {
    switch (boardSort) {
      case "due": return (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
      case "status": { const ea = effectiveStatus(a, asOf || null, activity), eb = effectiveStatus(b, asOf || null, activity); return statusRank(ea) - statusRank(eb) || (a.dueDate || "").localeCompare(b.dueDate || ""); }
      case "owner": return (a.owner || "").localeCompare(b.owner || "");
      case "product": return dispName(a.productId).localeCompare(dispName(b.productId));
      case "updated": return (b.updatedAt || "").localeCompare(a.updatedAt || "");
      default: return priorityOf(a) - priorityOf(b) || (a.dueDate || "9999").localeCompare(b.dueDate || "9999");
    }
  }, [boardSort, asOf, activity, dispName]);

  // ---- links: the address follows the view (UI-11) ----
  // People are linked by account id. A name with no account has no id, so that
  // filter stays out of the address.
  const personId = useCallback((name: string) => {
    const m = presence.find((x) => nn(x.name) === nn(name));
    return m?.id || tasks.find((t) => t.owner === name && t.ownerUserId)?.ownerUserId || "";
  }, [presence, tasks]);
  const personName = useCallback((id: string, names: string[]) => names.find((n) => personId(n) === id) || "", [personId]);
  const linkId = (name: string, names: string[]) => { const id = name && personId(name); return id && personName(id, names) === name ? id : ""; };
  function viewQuery(v: MainView, board: string | null = null): string {
    const link: ViewLink = { view: v };
    if (board) { link.productBoard = board; link.asof = asOf; }
    else if (FILTER_VIEWS.includes(v)) {
      Object.assign(link, {
        team: filters.team, product: filters.product, status: filters.status, asof: asOf,
        owner: linkId(filters.owner, people), manager: linkId(filters.pm, pmList),
        request: filters.sr ? scopedTasks.find((t) => t.serviceRequest === filters.sr)?.id : "",
      });
    }
    if (v === "report" && (range.from !== addDaysYMD(todayYMD(), -6) || range.to !== todayYMD())) { link.from = range.from; link.to = range.to; }
    return buildQuery(link);
  }
  // Show what a link asks for, within what this person can already see. Returns
  // false when some of it is not available to them.
  const applyLink = useCallback((link: ViewLink): boolean => {
    if (!link.view) return true;
    const want = link.view;
    const m = [mode, ...hats].find((h) => tabsFor(h).some(([v]) => v === want));
    if (!m) return false;
    let whole = true;
    const pick = (asked: string | undefined, found: string | undefined | null) => { if (asked && !found) whole = false; return found || ""; };
    setChosenMode(m); setView(want);
    setProductBoardId(pick(link.productBoard, link.productBoard && productById[link.productBoard]?.id) || null);
    setFilters({
      ...EMPTY_FILTERS, team: link.team || "", status: link.status || "",
      product: pick(link.product, link.product && productById[link.product]?.id),
      owner: m === "owner" ? "" : pick(link.owner, link.owner && personName(link.owner, people)),
      pm: pick(link.manager, link.manager && personName(link.manager, pmList)),
      sr: pick(link.request, link.request && scopedTasks.find((t) => t.id === link.request)?.serviceRequest),
    });
    setAsOf(link.asof || "");
    setRange({ from: link.from || addDaysYMD(todayYMD(), -6), to: link.to || todayYMD() });
    return whole;
  }, [mode, hats, tabsFor, productById, personName, people, pmList, scopedTasks]);

  // Open the linked view once the data that resolves its ids is here.
  const [linkReady, setLinkReady] = useState(false);
  useEffect(() => {
    if (linkReady || loading || !presenceLoaded) return;
    if (!applyLink(parseQuery(window.location.search))) flash("Part of this link is not available to you");
    setLinkReady(true);
  }, [linkReady, loading, presenceLoaded, applyLink, flash]);

  // A new view or product board adds a history entry; a filter change updates the
  // current one, so Back returns to the previous view rather than undoing filters.
  const nav = useRef<{ key: string; pending: (() => void) | null }>({ key: "", pending: null });
  const address = linkReady ? viewQuery(view, productBoardId) : "";
  useEffect(() => {
    if (!linkReady) return;
    const key = `${view}|${productBoardId || ""}`;
    const snap: Snapshot = { view, productBoardId, filters, asOf, range, mode };
    const url = window.location.pathname + address;
    const write = (how: "pushState" | "replaceState") => { try { window.history[how]({ pb: snap }, "", url); } catch {} };
    if (nav.current.key && nav.current.key !== key) {
      nav.current.pending?.(); // finish the entry being left
      nav.current = { key, pending: null };
      write("pushState");
      return;
    }
    nav.current.key = key;
    // Browsers limit how often the address may change, so typing is grouped.
    const run = () => { nav.current.pending = null; write("replaceState"); };
    nav.current.pending = run;
    const t = setTimeout(run, 200);
    return () => clearTimeout(t);
  }, [linkReady, address, view, productBoardId, filters, asOf, range, mode]);
  useEffect(() => {
    if (!linkReady) return;
    const onPop = (e: PopStateEvent) => {
      const s = (e.state as { pb?: Snapshot } | null)?.pb;
      const link = parseQuery(window.location.search);
      nav.current = { key: s ? `${s.view}|${s.productBoardId || ""}` : `${link.view || view}|${link.productBoard || ""}`, pending: null };
      setDetailProduct(null);
      if (!s) { applyLink(link); return; }
      setChosenMode(s.mode); setView(s.view); setProductBoardId(s.productBoardId); setFilters(s.filters); setAsOf(s.asOf); setRange(s.range);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [linkReady, applyLink, view]);
  const viewLabel = tabDefs.find(([v]) => v === view)?.[1] || "";
  useEffect(() => { if (viewLabel) document.title = `${viewLabel} · ProdBoard`; }, [viewLabel]);

  // ---- app-wide search (UI-10): Ctrl K, or Cmd K on a Mac ----
  const [searchOpen, setSearchOpen] = useState(false);
  const [mac, setMac] = useState(false);
  useEffect(() => {
    setMac(/Mac|iPhone|iPad/.test(navigator.platform));
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      // Leave an open form or panel alone: it may hold unsaved work.
      if (!document.querySelector('[role="dialog"],[role="alertdialog"]')) setSearchOpen(true);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // ---- sidebar (UI-09) ----
  // Open by default where all five columns still fit beside it; after that, the
  // person's own choice is remembered.
  const [navOpen, setNavOpen] = useState(false);
  const [navPanel, setNavPanel] = useState(false);
  useEffect(() => {
    const wide = matchMedia("(min-width:1620px)");
    const phone = matchMedia("(max-width:767px)");
    const fit = () => { const saved = ls("pdt_nav", ""); setNavOpen(saved ? saved === "open" : wide.matches); if (!phone.matches) setNavPanel(false); };
    fit();
    wide.addEventListener("change", fit); phone.addEventListener("change", fit);
    return () => { wide.removeEventListener("change", fit); phone.removeEventListener("change", fit); };
  }, []);
  function toggleNav() { lsSet("pdt_nav", navOpen ? "closed" : "open"); setNavOpen(!navOpen); }
  const navItem = (v: MainView): NavItem[] => {
    const label = tabDefs.find(([x]) => x === v)?.[1];
    if (!label) return [];
    const count = v === "board" && !loading ? visible.filter((t) => !t.pending).length : v === "approvals" ? pendingForMe.length : undefined;
    return [{ key: v as NavKey, label, count, href: `/dashboard${viewQuery(v)}`, current: view === v, onSelect: () => { setView(v); setProductBoardId(null); } }];
  };
  const navSections: NavSection[] = [
    { label: "My work", items: (["mytasks", "myreviews", "myproducts", "approvals", "feedbacks"] as MainView[]).flatMap(navItem) },
    { label: "Workspace", items: [...(["board", "products", "sheet"] as MainView[]).flatMap(navItem), { key: "groups", label: "Groups", onSelect: () => setGroupsModalOpen(true) }] },
    { label: "Reports", items: (["report", "activity"] as MainView[]).flatMap(navItem) },
  ];
  const navSettings: NavItem | undefined = isAdmin && mode === "pm" ? { key: "settings", label: "Org settings", onSelect: () => setOrgTab("general") } : undefined;

  // The header's + Task. On a product's board it starts on that product, when
  // the user may add to it.
  function addTask() {
    const p = productBoardId ? productById[productBoardId] : null;
    const preProduct = p && !p.decommissioned && productWritable(p) ? p.id : null;
    setTaskModal({ open: true, editing: null, preProduct, ownerCreate: !canWrite });
  }

  async function logout() { await api("/api/auth/logout", { method: "POST" }); router.push("/login"); router.refresh(); }

  function moveStatus(id: string, ns: StatusKey) {
    const t = tasks.find((x) => x.id === id); if (!t || t.status === ns || asOf) return;
    if (!taskWritable(t)) { flash("This task belongs to a team you are not in"); return; }
    // Moving out of Not started needs a start and due date: open the editor to fill them.
    if (ns !== "NOT_STARTED" && (!t.startDate || !t.dueDate)) {
      setTaskModal({ open: true, editing: t, preStatus: ns });
      flash(`Set a start and due date to move this to ${statusMeta(ns).label}`);
      return;
    }
    // A blocked task needs a reason: open the editor to capture it.
    if (ns === "BLOCKED" && !(t.blocker || "").trim()) {
      setTaskModal({ open: true, editing: t, preStatus: ns });
      flash("Add a reason for the blocker to mark this Blocked");
      return;
    }
    // Confirm the move before it is applied.
    setMoveConfirm({ id, ns, title: t.title, from: t.status });
  }
  async function performMove(id: string, ns: StatusKey) {
    setTasks((prev) => prev.map((x) => (x.id === id ? { ...x, status: ns } : x))); // optimistic
    try { await api(`/api/tasks/${id}`, { method: "PATCH", body: JSON.stringify({ status: ns }) }); await reloadWork(); flash(`Moved to ${statusMeta(ns).label}`); }
    catch (e) { flash((e as Error).message); reloadWork(); }
  }

  // ---- export ----
  function eventText(a: Activity): string {
    if (a.type === "created") return `Created (${a.toStatus ? statusMeta(a.toStatus).label : ""})`;
    if (a.type === "status") return `Moved ${a.fromStatus ? statusMeta(a.fromStatus).label + " to " : "to "}${a.toStatus ? statusMeta(a.toStatus).label : ""}`;
    if (a.type === "note") return `Update: ${a.content || ""}`;
    return a.content || "Updated";
  }
  function doExport() {
    if (!olderReady) { flash("Still loading older history. Try the export again in a moment"); return; }
    if (view === "report") { exportReport(); return; }
    const header: unknown[][] = [];
    if (asOf) header.push([`VIEW FROM ${fmtDate(asOf + "T12:00:00")} (close of business). Historical, not live`]);
    header.push(["Exported", new Date().toLocaleString(), asOf ? `As of ${asOf}` : "Live"]);
    header.push([]);
    const rows: unknown[][] = [["Task", "Context", "Product", "Task owner", "Start date", "Due date", "Status", "Latest update", "Priority", "Team", "Service request", "Blocker", "Created by", "Overdue"]];
    visible.slice().sort(cmpTasks).forEach((t) => {
      const e = effectiveStatus(t, asOf || null, activity); const lu = lastUpdateFor(t.id, activity);
      rows.push([t.title, t.context || "", dispName(t.productId), t.owner, isoToYMD(t.startDate), isoToYMD(t.dueDate), statusMeta(e.status).label, lu ? fmtTs(lu.ts) : "", `Level ${priorityOf(t)}`, t.team, t.serviceRequest || "", t.blocker || "", t.createdBy || "", e.overdue ? "Overdue" : ""]);
    });
    downloadCSV(`prodboard${asOf ? "-asof-" + asOf : ""}.csv`, [...header, ...rows]);
  }
  function exportReport() {
    const fromT = new Date(range.from + "T00:00:00").getTime(); const toT = new Date(range.to + "T23:59:59.999").getTime();
    const moved = scopedActivity.filter((a) => { const ts = new Date(a.ts).getTime(); return ts >= fromT && ts <= toT && a.type !== "product"; }).sort((a, b) => +new Date(a.ts) - +new Date(b.ts));
    const header: unknown[][] = [["Weekly delivery report"], ["Period", `${fmtDate(range.from + "T12:00:00")} to ${fmtDate(range.to + "T12:00:00")}`], ["Generated", new Date().toLocaleString()], []];
    const rows: unknown[][] = [["Service request", "Product", "Task", "Event", "By", "When", "Resulting status"]];
    moved.forEach((a) => { const t = tasks.find((x) => x.id === a.taskId); rows.push([t?.serviceRequest || "General / no request", dispName(t?.productId ?? null), t?.title || a.taskTitle || "", eventText(a), a.author || "", fmtTs(a.ts), a.toStatus ? statusMeta(a.toStatus).label : ""]); });
    downloadCSV(`weekly-report-${range.from}-to-${range.to}.csv`, [...header, ...rows]);
  }

  const navLogo = (
    <Link href="/" className="logo navlogo" style={{ textDecoration: "none", color: "inherit" }} title="Go to ProdBoard home">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="navmark" src="/prodboard-icon.png" alt="ProdBoard home" width={30} height={30} />
      <BrandLogo height={26} sub={orgName || undefined} />
    </Link>
  );
  // Quieter details that used to sit in the header.
  const navFoot = (
    <>
      <button type="button" className="navitem navonline" data-tip={`Who's online (${onlineCount}) and last seen`} onClick={() => { setNavPanel(false); setPresenceOpen((o) => !o); }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 4.8a3.5 3.5 0 0 1 0 6.4M18 14.5a6.5 6.5 0 0 1 3.5 5.5" /></svg>
        <span className="navtext">Who&rsquo;s online</span><span className="onlinecount tnum"><span className="sr-only">, </span>{onlineCount}</span>
      </button>
      {lastActivity && <div className="navupd" title={`${eventText(lastActivity)} by ${lastActivity.author}`}>Updated {relTime(lastActivity.ts)}{lastActivity.author ? ` by ${lastActivity.author}` : ""}</div>}
    </>
  );
  const boardProduct = productBoardId ? productById[productBoardId] : undefined;
  const pickSort = (s: string) => { setBoardSort(s); lsSet("pdt_bsort", s); };
  const pickMyTaskView = (v: "list" | "grid") => { setMyTaskView(v); lsSet("pdt_mtview", v); };
  const drawerTask = drawerTaskId ? tasks.find((t) => t.id === drawerTaskId) || null : null;
  const staging = process.env.NEXT_PUBLIC_APP_ENV === "staging";

  return (
    <HLContext.Provider value={hlCtx}>
      <div className="app">
      {staging && <div className="stagingbar">Staging environment, for testing only. Your real work lives at <a href="https://prodboard.app">prodboard.app</a>.</div>}
      <a href="#main" className="skiplink">Skip to content</a>
      <div className="shell">
      <Sidebar open={navOpen} onToggle={toggleNav} logo={navLogo} sections={navSections} settings={navSettings} foot={navFoot} />
      <div className="appmain">
      <header className="brand">
        <button type="button" className="iconbtn navopen" aria-label="Menu" aria-haspopup="dialog" aria-expanded={navPanel} onClick={() => setNavPanel(true)}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16" /></svg>
        </button>
        <h1 className="viewtitle">{viewLabel || "ProdBoard"}</h1>
        <div className="spacer" />
        <button type="button" className="searchbtn" aria-haspopup="dialog" aria-keyshortcuts="Control+K Meta+K" title={`Search (${mac ? "⌘" : "Ctrl"} K)`} onClick={() => setSearchOpen(true)}>
          <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-4-4" /></svg>
          <span className="searchword">Search tasks and products</span> <kbd>{mac ? "⌘ K" : "Ctrl K"}</kbd>
        </button>
        {(canWrite || canOwnerCreate) && <button type="button" className="btn primary addtask" onClick={addTask}>+<span className="addword"> Task</span></button>}
        <button className="bellbtn" onClick={() => { setNotifOpen((o) => !o); }} title="Notifications" aria-label={`Notifications${notifUnread ? `, ${notifUnread} unread` : ""}`}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9" /><path d="M13.7 21a2 2 0 0 1-3.4 0" /></svg>
          {notifUnread > 0 ? <span className="bellcount">{notifUnread > 9 ? "9+" : notifUnread}</span> : null}
        </button>
        {hats.length > 1 && (
          <label className="modepick" title="Switch which hat you are acting under">
            <span className="modepick-k">Mode:</span>
            <select value={mode} onChange={(e) => pickMode(e.target.value as Mode)} aria-label="Mode">
              {hats.map((h) => <option key={h} value={h}>{MODE_LABEL[h]}</option>)}
            </select>
          </label>
        )}
        <div className="acctmenu">
          <button type="button" className="acctbtn" aria-haspopup="true" aria-expanded={acctOpen} aria-controls="acctpanel" onClick={() => setAcctOpen((o) => !o)} title="Account and settings">
            <span className="acct-avatar" aria-hidden="true">{(me.name || "?").trim().charAt(0).toUpperCase()}</span>
            <span className="acct-name">{me.name}</span>
            <span className="rolepill acct-role">{heldRoleLabels.join(" + ")}</span>
            <span className="caret" aria-hidden="true">▾</span>
            <span className="sr-only">, account menu</span>
          </button>
          {acctOpen && (
            <>
              <div className="hlscrim" onClick={() => setAcctOpen(false)} />
              <div className="acctpanel" id="acctpanel" role="dialog" aria-label="Account and settings">
                <div className="acct-head"><b>{me.name}</b><span className="hint">{me.email}</span><span className="rolepill" style={{ alignSelf: "flex-start" }}>{heldRoleLabels.join(" + ")}</span></div>
                {hats.length > 1 && (
                  <div className="acct-mode">
                    <label htmlFor="acct-mode-sel">Acting as</label>
                    <select id="acct-mode-sel" value={mode} onChange={(e) => { pickMode(e.target.value as Mode); setAcctOpen(false); }}>
                      {hats.map((h) => <option key={h} value={h}>{MODE_LABEL[h]}</option>)}
                    </select>
                  </div>
                )}
                <div className="acct-group">
                  <button type="button" autoFocus onClick={() => { setAcctOpen(false); setProfileOpen(true); }}>Your profile</button>
                  <button type="button" onClick={() => { setAcctOpen(false); setNotifPrefsOpen(true); }}>Email notifications</button>
                  <button type="button" onClick={() => { toggleTheme(); }}>
                    {darkNow
                      ? <><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>Switch to light theme</>
                      : <><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>Switch to dark theme</>}
                  </button>
                </div>
                {(isAdmin || isLead) && (
                  <div className="acct-group">
                    <div className="acct-k">Workspace</div>
                    {/* Admins reach Members, Invites and Feature alerts through Org settings. Leads cannot open
                        Org settings, so they keep Invite here; so does an admin acting under another mode. */}
                    {((isLead && !isAdmin) || (isAdmin && mode !== "pm")) && <button type="button" onClick={() => { setAcctOpen(false); setInviteOpen(true); }}>Invite people</button>}
                    {(isAdmin || isLead) && mode === "pm" && <button type="button" onClick={() => { setAcctOpen(false); setTeamsOpen(true); }}>Teams</button>}
                  </div>
                )}
                <div className="acct-group"><button type="button" className="acct-signout" onClick={logout}>Sign out</button></div>
                <button type="button" className="sr-only" aria-label="Close" onClick={() => setAcctOpen(false)}>Close</button>
              </div>
            </>
          )}
        </div>
      </header>

      <section className="controls" aria-label="View controls">
        {/* One row of controls for whichever view is showing. */}
        <div className="ctlrow">
          <div className="segmented" role="group" aria-label="Products shown">
            <button aria-pressed={!groupMode} onClick={selectMain}>Main</button>
            <button aria-pressed={groupMode} onClick={selectGroups}>Groups</button>
          </div>
          {boardProduct ? (
            <>
              <button className="btn ghost sm" onClick={() => setProductBoardId(null)}>← {tabDefs.find(([v]) => v === view)?.[1] || "Back"}</button>
              <div className="pbtitle">Product board: <b>{productDisplay(boardProduct)}</b></div>
              {boardProduct.decommissioned ? <span className="decbadge" style={{ margin: 0 }}>Decommissioned</span> : null}
              <span className="grow" />
              {pbView !== "kanban" && <SortSelect value={boardSort} onChange={pickSort} />}
              <ViewSwitch value={pbView} onChange={(v) => { setPbView(v); lsSet("pdt_pbview", v); }} />
              <MoreMenu items={[["Highlight presets", () => setHlPresetsOpen(true)]]} />
            </>
          ) : FILTER_VIEWS.includes(view) ? (
            <>
              <input type="search" className="ctlsearch" aria-label="Filter this view by text" placeholder="Filter this view…" value={filters.q} onChange={(e) => setFilters({ ...filters, q: e.target.value })} />
              <FilterMenu count={activeFilters.length} canClear={activeFilters.length > 0 || !!filters.q} onClear={() => { setFilters(EMPTY_FILTERS); setAsOf(""); }}>
                <div className="fpfield"><label htmlFor="flt-team">Team</label><select id="flt-team" value={filters.team} onChange={(e) => setFilters({ ...filters, team: e.target.value })}><option value="">All teams</option>{teamOptions.map((t) => <option key={t} value={t}>{t}</option>)}</select></div>
                <div className="fpfield"><label htmlFor="flt-product">Product</label><select id="flt-product" value={filters.product} onChange={(e) => setFilters({ ...filters, product: e.target.value })}><option value="">{activeGroup ? "All in group" : "All products"}</option>{[...scopedProducts].sort((a, b) => productOption(a).localeCompare(productOption(b))).map((p) => <option key={p.id} value={p.id}>{productOption(p)}</option>)}</select></div>
                {!ownerActing && <div className="fpfield"><label htmlFor="flt-owner">Owner</label><select id="flt-owner" value={filters.owner} onChange={(e) => setFilters({ ...filters, owner: e.target.value })}><option value="">All owners</option>{people.map((o) => <option key={o} value={o}>{o}</option>)}</select></div>}
                <div className="fpfield"><label htmlFor="flt-sr">Service request</label><select id="flt-sr" value={filters.sr} onChange={(e) => setFilters({ ...filters, sr: e.target.value })}><option value="">All requests</option>{srList.map((s) => <option key={s} value={s}>{s}</option>)}</select></div>
                {!pmScoped && <div className="fpfield"><label htmlFor="flt-pm">Manager</label><select id="flt-pm" value={filters.pm} onChange={(e) => setFilters({ ...filters, pm: e.target.value })}><option value="">All managers</option>{pmList.map((p) => <option key={p} value={p}>{p}</option>)}</select></div>}
                <div className="fpfield"><label htmlFor="flt-status">Status</label><select id="flt-status" value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}><option value="">All statuses</option>{EDIT_STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}<option value="OVERDUE">Overdue</option></select></div>
                <div className="fpfield"><label htmlFor="asof">As of</label><input id="asof" type="date" value={asOf} onChange={(e) => setAsOf(e.target.value)} /></div>
              </FilterMenu>
              {activeFilters.map(([key, label, clear]) => (
                <button key={key} type="button" className="ftag" aria-label={`Remove filter ${label}`} title={(key === "owner" && !linkId(filters.owner, people)) || (key === "pm" && !linkId(filters.pm, pmList)) ? `${label}. Not included in this view's link, because this person has no account` : label} onClick={() => { document.getElementById("filtersbtn")?.focus(); clear(); }}><span className="ftag-t">{label}</span><span aria-hidden="true">✕</span></button>
              ))}
              <span className="grow" />
              {view === "board" && boardView !== "kanban" && <SortSelect value={boardSort} onChange={pickSort} />}
              {view === "board" && <ViewSwitch value={boardView} onChange={(v) => { setBoardView(v); lsSet("pdt_bview", v); }} />}
              {(view === "mytasks" || view === "myreviews") && (
                <div className="segmented" role="group" aria-label="View">
                  <button aria-pressed={myTaskView === "list"} onClick={() => pickMyTaskView("list")}>List</button>
                  <button aria-pressed={myTaskView === "grid"} onClick={() => pickMyTaskView("grid")}>Card grid</button>
                </div>
              )}
              <MoreMenu items={[
                ["Export CSV", doExport],
                ...(isAdmin ? [["Import tasks", () => setTaskImportOpen(true)] as MoreItem] : []),
                ...(view === "board" ? [["Highlight presets", () => setHlPresetsOpen(true)] as MoreItem] : []),
                ...(view === "mytasks" && claimable.length > 0 ? [[`Claim tasks (${claimable.length})`, () => setClaimOpen(true)] as MoreItem] : []),
              ]} />
            </>
          ) : null}
        </div>
        {groupMode && (
          <div className="grouppanel">
            {groups.length === 0 ? (
              <span className="hint">No groups yet. Create one to view a set of products together.</span>
            ) : (
              <div className="grouppills">
                {groups.map((g) => (
                  <button key={g.id} className={`gpill${selectedGroupId === g.id ? " on" : ""}`} onClick={() => pickGroup(g.id)} title={`${groupCounts[g.id] ?? 0} task${(groupCounts[g.id] ?? 0) === 1 ? "" : "s"}`}>
                    {g.name}<span className="gcount">{groupCounts[g.id] ?? 0}</span>
                  </button>
                ))}
              </div>
            )}
            <span className="grow" />
            <button className="btn ghost sm" onClick={() => setGroupsModalOpen(true)}>Manage groups</button>
          </div>
        )}
      </section>

      <div className="appscroll">
      <div role="status">{needKey && (!olderReady || older.limited) ? <div className="histnote">{!olderReady ? "Loading older history…" : "Some older history is missing for this period, so statuses and counts may be incomplete. Try a shorter period."}</div> : null}</div>
      {asOf && (
        <div className="asof-banner">
          <span>⏱ Historical view. Board shown as of close of business</span>
          <span className="tag">VIEW FROM {fmtDate(asOf + "T12:00:00")}</span>
          <button className="btn ghost sm" onClick={() => setAsOf("")}>Back to live</button>
        </div>
      )}

      <main id="main" tabIndex={-1}>
        <div>
        {featureAlerts.length > 0 && (
          <div className="fa-stack">
            {featureAlerts.map((a) => (
              <div className="fa-card" key={a.id}>
                <div className="fa-main">
                  <div className="fa-title"><span className="fa-tag">New</span>{a.title}</div>
                  <div className="fa-body">{a.body}</div>
                  {a.linkUrl ? <a className="fa-link" href={a.linkUrl} target="_blank" rel="noopener noreferrer">{a.linkLabel || "Learn more"}</a> : null}
                </div>
                <button className="btn sm" onClick={() => dismissFeatureAlert(a.id)}>Got it</button>
              </div>
            ))}
          </div>
        )}
        {loading ? <div className="empty"><h3>Loading…</h3></div>
          : productBoardId ? <ProductBoard product={productById[productBoardId]} tasks={tasks.filter((t) => t.productId === productBoardId)} asOf={asOf} activity={activity} pbView={pbView} cmpTasks={cmpTasks} dispName={dispName} canWrite={productWritable(productById[productBoardId])} canMoveTask={taskWritable} onBack={() => setProductBoardId(null)} onOpenTask={setDrawerTaskId} onMove={moveStatus} />
          : view === "board" ? <Board tasks={visible.filter((t) => !t.pending)} allCount={scopedTasks.filter((t) => !t.pending).length} asOf={asOf} activity={activity} boardView={boardView} cmpTasks={cmpTasks} dispName={dispName} canWrite={canWrite} canMoveTask={taskWritable} onOpenTask={setDrawerTaskId} onMove={moveStatus} />
          : view === "products" || view === "myproducts" ? <ProductsView products={view === "myproducts" ? myProducts : scopedProducts} tasks={scopedTasks} layout={productLayout} setLayout={(l) => { setProductLayout(l); lsSet("pdt_plo", l); }} sort={productSort} setSort={(s) => { setProductSort(s); lsSet("pdt_psort", s); }} query={productQuery} setQuery={setProductQuery} showDecom={showDecom} setShowDecom={setShowDecom} canWrite={canWrite} canWriteProduct={productWritable} isAdmin={isAdmin} onCreate={() => setProdCreateOpen(true)} onImport={() => setImportOpen(true)} onSettings={setProdSettings} onDetail={setDetailProduct} onAdd={(pid) => setTaskModal({ open: true, editing: null, preProduct: pid })} onDecom={requestDecom} />
          : view === "mytasks" ? <MyTasksView tasks={visible.filter((t) => t.ownerUserId === me.id)} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} tview={myTaskView} onOpenTask={setDrawerTaskId} claimableCount={claimable.length} onClaim={() => setClaimOpen(true)} />
          : view === "myreviews" ? <MyReviewsView tasks={visible.filter((t) => t.reviewerUserId === me.id)} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} tview={myTaskView} onOpenTask={setDrawerTaskId} />
          : view === "sheet" ? <Sheet tasks={visible.filter((t) => !t.pending)} asOf={asOf} activity={activity} dispName={dispName} onOpenTask={setDrawerTaskId} />
          : view === "approvals" ? <ApprovalsView tasks={pendingForMe} activity={activity} dispName={dispName} onOpenTask={setDrawerTaskId} />
          : view === "feedbacks" ? <FeedbacksView tasks={scopedTasks.filter((t) => t.ownerDoneAt && !t.pending)} activity={activity} dispName={dispName} onOpenTask={setDrawerTaskId} />
          : view === "report" ? <Report tasks={scopedTasks.filter((t) => !t.pending)} activity={scopedActivity} dispName={dispName} range={range} setRange={setRange} eventText={eventText} />
          : <Feed activity={scopedActivity} tasks={scopedTasks} />}
        </div>
      </main>
      </div>
      </div>
      </div>
      </div>
      {searchOpen && <SearchPanel tasks={tasks} products={products} onClose={() => setSearchOpen(false)} onTask={(id) => { setDetailProduct(null); setDrawerTaskId(id); }} onProduct={setDetailProduct} />}
      {navPanel && <SidebarPanel onClose={() => setNavPanel(false)} logo={navLogo} sections={navSections} settings={navSettings} foot={navFoot} />}

      {taskModal.open && (
        <TaskModal editing={taskModal.editing} preProduct={taskModal.preProduct ?? null} preStatus={taskModal.preStatus ?? null} products={writeSet ? products.filter((p) => productWritable(p)) : products} teamOptions={teamOptions} people={people} registered={registeredOwners} srList={srList} tasks={tasks} members={presence} isAdmin={me.role === "ADMIN"}
          ownerMode={!!taskModal.ownerCreate} meName={me.name} pickProducts={pickable} involvedIds={involvedProductIds}
          onClose={() => setTaskModal({ open: false, editing: null })}
          onAddTeam={async (name) => { try { const r = await api("/api/teams", { method: "POST", body: JSON.stringify({ name }) }); setTeams(r.teams); return r.teams as string[]; } catch (e) { flash((e as Error).message); return teamOptions; } }}
          onSaved={async (msg) => { setTaskModal({ open: false, editing: null }); await reloadWork(); flash(msg); }} />
      )}

      {drawerTask && (
        <TaskDrawer task={drawerTask} activity={activity} dispName={dispName} asOf={asOf} canWrite={taskWritable(drawerTask)} ownerActing={ownerActing} reviewerActing={reviewerActing} meId={me.id} meName={me.name} members={presence}
          onClose={() => setDrawerTaskId(null)}
          onEdit={(t) => { setDrawerTaskId(null); setTaskModal({ open: true, editing: t, ownerCreate: canOwnerCreate }); }}
          onPosted={async (msg) => { await reloadWork(); flash(msg); }} />
      )}

      {detailProduct && productById[detailProduct] && (
        <ProductDetail product={productById[detailProduct]} tasks={tasks.filter((t) => t.productId === detailProduct)} activity={activity} asOf={asOf} canWrite={productWritable(productById[detailProduct])}
          onClose={() => setDetailProduct(null)}
          onOpenTask={(id) => { setDetailProduct(null); setDrawerTaskId(id); }}
          onBoard={() => { const id = detailProduct; setDetailProduct(null); setProductBoardId(id); }}
          onAdd={() => { const id = detailProduct; setTaskModal({ open: true, editing: null, preProduct: id }); }}
          onSettings={() => { const id = detailProduct; setDetailProduct(null); setProdSettings(id); }} />
      )}

      {prodCreateOpen && (
        <ProductCreateModal people={people} onClose={() => setProdCreateOpen(false)}
          onCreate={async (body) => { try { await api("/api/products", { method: "POST", body: JSON.stringify(body) }); setProdCreateOpen(false); await reloadProducts(); flash("Product added"); } catch (e) { flash((e as Error).message); } }} />
      )}

      {prodSettings && productById[prodSettings] && (
        <ProductSettingsModal product={productById[prodSettings]} people={people} isAdmin={isAdmin} onClose={() => setProdSettings(null)}
          onSave={async (body) => { try { await api(`/api/products/${prodSettings}`, { method: "PATCH", body: JSON.stringify(body) }); setProdSettings(null); await reloadProducts(); flash("Product updated"); } catch (e) { flash((e as Error).message); } }}
          onDecom={() => { const id = prodSettings; setProdSettings(null); requestDecom(id); }} />
      )}

      {profileOpen && <ProfileModal currentName={me.name} onClose={() => setProfileOpen(false)} onSaved={async (msg) => { setProfileOpen(false); flash(msg); await loadAll(); router.refresh(); }} flash={flash} />}

      {importOpen && <ImportModal onClose={() => setImportOpen(false)} onDone={async (msg) => { setImportOpen(false); await reloadProducts(); flash(msg); }} flash={flash} />}

      {taskImportOpen && <TaskImportModal onClose={() => setTaskImportOpen(false)} onDone={async (msg) => { setTaskImportOpen(false); await loadAll(); flash(msg); }} flash={flash} />}

      {moveConfirm && (
        <ConfirmAction
          title="Move this task?"
          message={<>Move <b>{moveConfirm.title}</b> from <b>{statusMeta(moveConfirm.from).label}</b> to <b>{statusMeta(moveConfirm.ns).label}</b>?</>}
          confirmLabel={`Move to ${statusMeta(moveConfirm.ns).label}`}
          busy={moveBusy}
          onConfirm={async () => { const mc = moveConfirm; setMoveBusy(true); await performMove(mc.id, mc.ns); setMoveBusy(false); setMoveConfirm(null); }}
          onCancel={() => { if (!moveBusy) setMoveConfirm(null); }}
        />
      )}
      {decomConfirm && productById[decomConfirm] && (
        <ConfirmAction
          title="Decommission this product?"
          message={<>Decommission <b>{productOption(productById[decomConfirm])}</b>? It will be hidden from the product list and can no longer take new tasks. Its existing tasks stay as they are. You can recommission it later.</>}
          confirmLabel="Decommission"
          busy={decomBusy}
          onConfirm={async () => { const id = decomConfirm; setDecomBusy(true); await toggleDecom(id); setDecomBusy(false); setDecomConfirm(null); }}
          onCancel={() => { if (!decomBusy) setDecomConfirm(null); }}
        />
      )}
      {inviteOpen && <InviteModal isAdmin={isAdmin} onClose={() => setInviteOpen(false)} flash={flash} />}

      {teamsOpen && <TeamsModal isAdmin={isAdmin} onClose={() => setTeamsOpen(false)} flash={flash} />}
      {orgTab && (() => {
        const tabs = <OrgTabs tab={orgTab} onTab={setOrgTab} />;
        const close = () => setOrgTab(null);
        if (orgTab === "members") return <MembersModal meId={me.id} onClose={close} flash={flash} tabs={tabs} />;
        if (orgTab === "invites") return <InviteModal isAdmin={isAdmin} onClose={close} flash={flash} tabs={tabs} />;
        if (orgTab === "alerts") return <FeatureAlertsModal onClose={close} flash={flash} onChanged={loadFeatureAlerts} tabs={tabs} />;
        return <OrgSettingsModal meId={me.id} onClose={close} flash={flash} tabs={tabs} />;
      })()}

      {groupsModalOpen && <GroupsModal groups={groups} products={products} tasks={tasks} onClose={() => setGroupsModalOpen(false)} onChanged={reloadWork} onActivate={activateGroup} flash={flash} />}

      {presenceOpen && <PresencePanel members={presence} meId={me.id} onClose={() => setPresenceOpen(false)} />}

      {notifOpen && <NotificationPanel items={notifs} unread={notifUnread} onOpenItem={openNotif} onMarkAll={markAllNotifs} onSettings={() => { setNotifOpen(false); setNotifPrefsOpen(true); }} onClose={() => setNotifOpen(false)} />}

      {notifPrefsOpen && <NotificationsModal onClose={() => setNotifPrefsOpen(false)} flash={flash} />}

      {claimOpen && <ClaimModal productById={productById} onClose={() => setClaimOpen(false)} flash={flash} onClaimed={async () => { await reloadWork(); api("/api/me/claimable").then((c) => setClaimable(c.tasks || [])).catch(() => {}); }} />}

      {hlMenu && <HighlightMenu taskId={hlMenu.taskId} x={hlMenu.x} y={hlMenu.y} presets={hlPresets} current={highlights[hlMenu.taskId]} onPick={(c) => { setHighlight(hlMenu.taskId, c); setHlMenu(null); }} onEditPresets={() => { setHlMenu(null); setHlPresetsOpen(true); }} onClose={() => setHlMenu(null)} />}

      {hlPresetsOpen && <HighlightPresetsModal presets={hlPresets} onClose={() => setHlPresetsOpen(false)} onSaved={(p) => { setHlPresets(p); setHlPresetsOpen(false); flash("Highlight presets saved"); }} flash={flash} />}

      <div className="toast-region" role="status" aria-live="polite">{toast && <div className="toast">{toast}</div>}</div>
      <DialogManager />
    </HLContext.Provider>
  );

  // Decommissioning asks first; recommissioning is the undo, so it does not.
  function requestDecom(id: string) {
    const p = productById[id]; if (!p) return;
    if (p.decommissioned) { toggleDecom(id); return; }
    setDecomConfirm(id);
  }
  async function toggleDecom(id: string) {
    const p = productById[id]; if (!p) return;
    try { await api(`/api/products/${id}`, { method: "PATCH", body: JSON.stringify({ decommissioned: !p.decommissioned }) }); await reloadProducts(); flash(p.decommissioned ? "Product recommissioned" : "Product decommissioned"); }
    catch (e) { flash((e as Error).message); }
  }
}

// ---------------- Board ----------------
// A task's timeline: start to due when a start date exists, otherwise just the due date.
function timelineText(t: Task): string {
  if (!t.dueDate && !t.startDate) return "Not scheduled";
  const due = t.dueDate ? fmtDate(t.dueDate) : "";
  const start = t.startDate ? fmtDate(t.startDate) : "";
  if (start && due) return start !== due ? `${start} to ${due}` : due;
  return due || start;
}
// What every card shows under its title: owner and due date, plus the product
// (unless the board is for one product) and a one-line blocker when there is one.
// Team, service request and start date are in the task panel.
function CardMeta({ t, e, product }: { t: Task; e: Effective; product?: string }) {
  return (
    <>
      <div className="meta">
        {product ? <span>{product}</span> : null}
        <span className="who">{t.owner || "No owner"}</span>
        <span className={`tnum due${e.overdue ? " late" : ""}`}>{t.dueDate ? `Due ${fmtDate(t.dueDate)}` : "No due date"}</span>
      </div>
      {t.blocker ? <div className="meta oneline" title={t.blocker}><BlockerNote text={t.blocker} /></div> : null}
    </>
  );
}

function ViewSwitch({ value, onChange }: { value: BoardView; onChange: (v: BoardView) => void }) {
  return (
    <div className="segmented" role="group" aria-label="View">
      <button data-on={value === "kanban"} aria-pressed={value === "kanban"} onClick={() => onChange("kanban")}>Kanban</button>
      <button aria-pressed={value === "list"} onClick={() => onChange("list")}>List</button>
      <button aria-pressed={value === "grid"} onClick={() => onChange("grid")}>Card grid</button>
    </div>
  );
}
// A compact "View" dropdown for the products toolbar: two options, Cards or List.
function ViewMenu({ value, onChange }: { value: "cards" | "list"; onChange: (v: "cards" | "list") => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    function onDoc(e: MouseEvent) { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); }
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") { setOpen(false); ref.current?.querySelector<HTMLElement>(".viewbtn")?.focus(); } }
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("mousedown", onDoc); document.removeEventListener("keydown", onKey); };
  }, [open]);
  const pick = (v: "cards" | "list") => { onChange(v); setOpen(false); };
  return (
    <div className="viewmenu" ref={ref}>
      <button type="button" className="btn sm viewbtn" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" /><path d="M8 21h8M12 17v4" /></svg>
        View <span className="caret">▾</span>
      </button>
      {open && (
        <div className="viewpop" role="menu">
          <button type="button" role="menuitemradio" aria-checked={value === "cards"} className={value === "cards" ? "on" : ""} onClick={() => pick("cards")}>Cards</button>
          <button type="button" role="menuitemradio" aria-checked={value === "list"} className={value === "list" ? "on" : ""} onClick={() => pick("list")}>List</button>
        </div>
      )}
    </div>
  );
}
// Close a small panel on a click outside it.
function useOutsideClose(ref: React.RefObject<HTMLElement>, open: boolean, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close(); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  });
}
// The Filters button and its panel. DialogManager gives the panel Escape, focus
// in, focus trap and focus return.
function FilterMenu({ count, canClear, onClear, children }: { count: number; canClear: boolean; onClear: () => void; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useOutsideClose(ref, open, () => setOpen(false));
  return (
    <div className="filtermenu" ref={ref}>
      <button type="button" id="filtersbtn" className="btn sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((o) => !o)}>Filters{count ? ` (${count})` : ""} <span className="caret" aria-hidden="true">▾</span></button>
      {open && (
        <div className="filterpanel" role="dialog" aria-label="Filters">
          <div className="fphead"><b>Filters</b><button type="button" className="iconbtn" aria-label="Close" onClick={() => setOpen(false)}>✕</button></div>
          <div className="fpgrid">{children}</div>
          <div className="fpfoot"><button type="button" className="btn sm" onClick={onClear} disabled={!canClear}>Clear</button></div>
        </div>
      )}
    </div>
  );
}
// Less used actions for the current view, behind one More button.
type MoreItem = [string, () => void];
function MoreMenu({ items }: { items: MoreItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useOutsideClose(ref, open, () => setOpen(false));
  return (
    <div className="viewmenu" ref={ref}
      onKeyDown={(e) => { if (open && e.key === "Escape") { e.preventDefault(); setOpen(false); btn.current?.focus(); } }}
      onBlur={(e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <button type="button" ref={btn} className="btn sm viewbtn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>More <span className="caret" aria-hidden="true">▾</span></button>
      {open && (
        <div className="viewpop">
          {/* Focus goes back to More first, so a dialog opened here returns to it. */}
          {items.map(([label, run]) => <button key={label} type="button" onClick={() => { btn.current?.focus(); setOpen(false); run(); }}>{label}</button>)}
        </div>
      )}
    </div>
  );
}
function SortSelect({ value, onChange }: { value: string; onChange: (s: string) => void }) {
  return (
    <>
      <label className="hint" htmlFor="bsort">Sort</label>
      <select id="bsort" value={value} onChange={(e) => onChange(e.target.value)}>
        {BSORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </>
  );
}

function KanbanBoard({ tasks, activity, asOf, cmpTasks, dispName, showProduct = true, canWrite, canMoveTask, onOpenTask, onMove }: {
  tasks: Task[]; activity: Activity[]; asOf: string; cmpTasks: (a: Task, b: Task) => number; dispName: (id: string | null) => string; showProduct?: boolean; canWrite: boolean; canMoveTask?: (t: Task) => boolean; onOpenTask: (id: string) => void; onMove: (id: string, ns: StatusKey) => void;
}) {
  const hl = useHl();
  const [over, setOver] = useState<string | null>(null);
  const drag = useRef<string | null>(null);
  const groups: Record<string, Task[]> = {}; REAL.forEach((s) => (groups[s] = []));
  // Columns follow the status on the day shown, so an "As of" board is true to that date.
  tasks.forEach((t) => { const s = effectiveStatus(t, asOf || null, activity).status; (groups[s] = groups[s] || []).push(t); });
  const canDrag = canWrite && !asOf;
  return (
    <div className="board">
      {REAL.map((s) => {
        const g = [...(groups[s] || [])].sort(cmpTasks);
        return (
          <div key={s} className={`col${over === s ? " drophover" : ""}`}
            onDragOver={(e) => { if (canDrag) { e.preventDefault(); setOver(s); } }}
            onDragLeave={() => setOver((o) => (o === s ? null : o))}
            onDrop={(e) => { e.preventDefault(); setOver(null); const id = drag.current || e.dataTransfer.getData("text/plain"); if (id) onMove(id, s); drag.current = null; }}>
            <h3><Chip status={s} /><span className="n tnum">{g.length}</span></h3>
            <div className="cards">
              {g.map((t) => {
                const e = effectiveStatus(t, asOf || null, activity);
                const c = hl.color(t.id);
                return (
                  <div key={t.id} className={`card${newLevel(t.createdAt) ? " isnew" : ""}${c ? " hl" : ""}`} draggable={canDrag && (!canMoveTask || canMoveTask(t))}
                    style={{ ["--new" as string]: newLevel(t.createdAt) || undefined, ["--sc" as string]: `var(${statusMeta(e.status).colorVar})`, ...(c ? { ["--hl" as string]: c } : {}) }}
                    onDragStart={(ev) => { drag.current = t.id; try { ev.dataTransfer.setData("text/plain", t.id); ev.dataTransfer.effectAllowed = "move"; } catch {} }}
                    onDragEnd={() => { drag.current = null; }}
                    onClick={() => onOpenTask(t.id)}>
                    <div className="tt-row"><button type="button" className="title cardopen" title={t.title}>{t.title}</button><span className="tt-actions"><PrBadge t={t} /><HighlightDot color={c} name={hl.name(t.id)} onClick={(ev) => hl.open(t.id, ev)} /></span></div>
                    {e.overdue ? <div style={{ marginTop: 6 }}><Chip status="OVERDUE" /></div> : null}
                    <CardMeta t={t} e={e} product={showProduct ? dispName(t.productId) : undefined} />
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// Recently created items get a "new" emphasis: an accent border and bold title,
// no fill. The accent strength is a 0..1 level that decays over a 2-hour window
// (1 at creation, 0 at the end), exposed as the CSS var --new so it fades out
// gradually. It re-computes on the dashboard's periodic refreshes.
// Normalize a name/label for case-insensitive matching (owners, group owner lists).
function nn(s: string): string { return (s || "").trim().toLowerCase(); }

const NEW_WINDOW_MS = 2 * 60 * 60 * 1000;
function newLevel(createdAt?: string): number {
  if (!createdAt) return 0;
  const age = Date.now() - new Date(createdAt).getTime();
  if (isNaN(age) || age < 0 || age >= NEW_WINDOW_MS) return 0;
  return 1 - age / NEW_WINDOW_MS;
}

function GridBoard({ tasks, activity, asOf, cmpTasks, dispName, showProduct = true, onOpenTask }: { tasks: Task[]; activity: Activity[]; asOf: string; cmpTasks: (a: Task, b: Task) => number; dispName: (id: string | null) => string; showProduct?: boolean; onOpenTask: (id: string) => void; }) {
  const hl = useHl();
  const arr = [...tasks].sort(cmpTasks);
  return (
    <div className="board-grid">
      {arr.map((t) => { const e = effectiveStatus(t, asOf || null, activity); const c = hl.color(t.id); return (
        <div key={t.id} className={`card${newLevel(t.createdAt) ? " isnew" : ""}${c ? " hl" : ""}`} style={{ ["--new" as string]: newLevel(t.createdAt) || undefined, ["--sc" as string]: `var(${statusMeta(e.status).colorVar})`, ...(c ? { ["--hl" as string]: c } : {}) }} onClick={() => onOpenTask(t.id)}>
          <div className="tt-row"><button type="button" className="title cardopen" title={t.title}>{t.title}</button><span className="tt-actions"><PrBadge t={t} /><HighlightDot color={c} name={hl.name(t.id)} onClick={(ev) => hl.open(t.id, ev)} /></span></div>
          <div style={{ marginTop: 6, display: "flex", gap: 6, alignItems: "center" }}><StatusChips e={e} />{t.pending ? <span className="awaitpill">Pending</span> : null}</div>
          <CardMeta t={t} e={e} product={showProduct ? dispName(t.productId) : undefined} />
        </div>
      ); })}
    </div>
  );
}

function ListBoard({ tasks, activity, asOf, cmpTasks, dispName, onOpenTask }: { tasks: Task[]; activity: Activity[]; asOf: string; cmpTasks: (a: Task, b: Task) => number; dispName: (id: string | null) => string; onOpenTask: (id: string) => void; }) {
  const hl = useHl();
  const arr = [...tasks].sort(cmpTasks);
  return (
    <div className="sheetwrap">
      <table className="sheet">
        <thead><tr><th><span className="sr-only">Highlight</span></th><th>Pri</th><th>Task</th><th>Product</th><th>Owner</th><th>Team</th><th>Status</th><th>Timeline</th><th>Request</th><th>Last update</th></tr></thead>
        <tbody>
          {arr.map((t) => { const e = effectiveStatus(t, asOf || null, activity); const lu = lastUpdateFor(t.id, activity); const c = hl.color(t.id); return (
            <tr key={t.id} className={`rowbtn${newLevel(t.createdAt) ? " isnew" : ""}${c ? " hl" : ""}`} style={{ ["--new" as string]: newLevel(t.createdAt) || undefined, ...(c ? { ["--hl" as string]: c } : {}) }} onClick={() => onOpenTask(t.id)}>
              <td><HighlightDot color={c} name={hl.name(t.id)} onClick={(ev) => hl.open(t.id, ev)} /></td>
              <td><PrBadge t={t} /></td>
              <td><div className="title"><button type="button" className="cardopen">{t.title}</button>{t.pending ? <span className="awaitpill" style={{ marginLeft: 6 }}>Pending</span> : null}</div>{t.blocker ? <div className="hint"><BlockerNote text={t.blocker} /></div> : null}</td>
              <td>{dispName(t.productId)}</td><td>{t.owner || "-"}</td><td>{t.team}</td>
              <td><StatusChips e={e} /></td>
              <td className={`tnum due ${e.overdue ? "late" : ""}`}>{timelineText(t)}</td>
              <td>{t.serviceRequest ? <span className="sr">{t.serviceRequest}</span> : <span className="hint">-</span>}</td>
              <td className="hint tnum">{lu ? relTime(lu.ts) : "-"}</td>
            </tr>
          ); })}
        </tbody>
      </table>
    </div>
  );
}

function Board(props: { tasks: Task[]; allCount: number; asOf: string; activity: Activity[]; boardView: BoardView; cmpTasks: (a: Task, b: Task) => number; dispName: (id: string | null) => string; canWrite: boolean; canMoveTask?: (t: Task) => boolean; onOpenTask: (id: string) => void; onMove: (id: string, ns: StatusKey) => void; }) {
  const { tasks, allCount, asOf, activity, boardView, cmpTasks, dispName, canWrite, canMoveTask, onOpenTask, onMove } = props;
  return (
    <>
      {!tasks.length ? (
        <div className="empty"><h3>{allCount ? "No tasks match these filters" : "No tasks yet"}</h3><p>{allCount ? "Adjust or clear the filters to see more." : canWrite ? "Add the first deliverable with + Task." : "Nothing has been added yet."}</p></div>
      ) : boardView === "kanban" ? <KanbanBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} canWrite={canWrite} canMoveTask={canMoveTask} onOpenTask={onOpenTask} onMove={onMove} />
        : boardView === "grid" ? <GridBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />
        : <ListBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />}
    </>
  );
}

function ProductBoard(props: { product?: Product; tasks: Task[]; asOf: string; activity: Activity[]; pbView: BoardView; cmpTasks: (a: Task, b: Task) => number; dispName: (id: string | null) => string; canWrite: boolean; canMoveTask?: (t: Task) => boolean; onBack: () => void; onOpenTask: (id: string) => void; onMove: (id: string, ns: StatusKey) => void; }) {
  const { product, tasks, asOf, activity, pbView, cmpTasks, dispName, canWrite, canMoveTask, onBack, onOpenTask, onMove } = props;
  if (!product) { onBack(); return null; }
  return (
    <>
      {!tasks.length ? (
        <div className="empty"><h3>No tasks in this product</h3><p>{product.decommissioned ? "This product is decommissioned." : "Add the first task with + Task. It also appears on the Board."}</p></div>
      ) : pbView === "kanban" ? <KanbanBoard showProduct={false} tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} canWrite={canWrite} canMoveTask={canMoveTask} onOpenTask={onOpenTask} onMove={onMove} />
        : pbView === "grid" ? <GridBoard showProduct={false} tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />
        : <ListBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />}
    </>
  );
}

// ---------------- Sheet ----------------
function Sheet({ tasks, asOf, activity, dispName, onOpenTask }: { tasks: Task[]; asOf: string; activity: Activity[]; dispName: (id: string | null) => string; onOpenTask: (id: string) => void; }) {
  const hl = useHl();
  if (!tasks.length) return <div className="empty"><h3>No tasks to show</h3></div>;
  const sorted = [...tasks].sort((a, b) => { const ea = effectiveStatus(a, asOf || null, activity), eb = effectiveStatus(b, asOf || null, activity); const i = statusRank(ea) - statusRank(eb); return i || (a.dueDate || "").localeCompare(b.dueDate || ""); });
  return (
    <div className="sheetwrap">
      <table className="sheet">
        <thead><tr><th><span className="sr-only">Highlight</span></th><th>Task</th><th>Product</th><th>Team</th><th>Owner</th><th>Status</th><th>Timeline</th><th>Request</th><th>Last update</th></tr></thead>
        <tbody>
          {sorted.map((t) => { const e = effectiveStatus(t, asOf || null, activity); const lu = lastUpdateFor(t.id, activity); const c = hl.color(t.id); return (
            <tr key={t.id} className={`rowbtn${newLevel(t.createdAt) ? " isnew" : ""}${c ? " hl" : ""}`} style={{ ["--new" as string]: newLevel(t.createdAt) || undefined, ...(c ? { ["--hl" as string]: c } : {}) }} onClick={() => onOpenTask(t.id)}>
              <td><HighlightDot color={c} name={hl.name(t.id)} onClick={(ev) => hl.open(t.id, ev)} /></td>
              <td><div className="title"><button type="button" className="cardopen">{t.title}</button></div>{t.blocker ? <div className="hint"><BlockerNote text={t.blocker} /></div> : null}</td>
              <td>{dispName(t.productId)}</td><td>{t.team}</td><td>{t.owner || "-"}</td>
              <td><StatusChips e={e} /></td>
              <td className={`tnum due ${e.overdue ? "late" : ""}`}>{timelineText(t)}</td>
              <td>{t.serviceRequest ? <span className="sr">{t.serviceRequest}</span> : <span className="hint">-</span>}</td>
              <td className="hint tnum">{lu ? relTime(lu.ts) : "-"}</td>
            </tr>
          ); })}
        </tbody>
      </table>
    </div>
  );
}

// ---------------- My tasks (owner persona) ----------------
function MyTasksView({ tasks, activity, asOf, cmpTasks, dispName, tview, onOpenTask, claimableCount, onClaim }: { tasks: Task[]; activity: Activity[]; asOf: string; cmpTasks: (a: Task, b: Task) => number; dispName: (id: string | null) => string; tview: "list" | "grid"; onOpenTask: (id: string) => void; claimableCount: number; onClaim: () => void; }) {
  return (
    <>
      {claimableCount > 0 ? <div className="claimbanner">Some tasks may be assigned to you under a different name. <button className="linklike" onClick={onClaim}>Review and claim them</button>.</div> : null}
      {!tasks.length ? (
        <div className="empty"><h3>No tasks linked to you yet</h3><p>{claimableCount > 0 ? "Claim the tasks assigned to you to see them here." : "Tasks you own will appear here once a PM assigns them to you."}</p></div>
      ) : tview === "grid" ? (
        <GridBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />
      ) : (
        <ListBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />
      )}
    </>
  );
}

// ---------------- My reviews (reviewer persona) ----------------
function MyReviewsView({ tasks, activity, asOf, cmpTasks, dispName, tview, onOpenTask }: { tasks: Task[]; activity: Activity[]; asOf: string; cmpTasks: (a: Task, b: Task) => number; dispName: (id: string | null) => string; tview: "list" | "grid"; onOpenTask: (id: string) => void; }) {
  return (
    <>
      {!tasks.length ? (
        <div className="empty"><h3>Nothing to review yet</h3><p>Tasks where you are named the reviewer will appear here, and you will be notified when one is ready for review.</p></div>
      ) : tview === "grid" ? (
        <GridBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />
      ) : (
        <ListBoard tasks={tasks} activity={activity} asOf={asOf} cmpTasks={cmpTasks} dispName={dispName} onOpenTask={onOpenTask} />
      )}
    </>
  );
}

function ClaimModal({ productById, onClose, flash, onClaimed }: { productById: Record<string, Product>; onClose: () => void; flash: (m: string) => void; onClaimed: () => Promise<void> | void; }) {
  const [rows, setRows] = useState<{ id: string; title: string; owner: string; productId: string | null }[]>([]);
  const [all, setAll] = useState(false);
  const [q, setQ] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const load = useCallback(async (showAll: boolean) => {
    setLoading(true);
    try { const d = await api(`/api/me/claimable${showAll ? "?all=1" : ""}`); setRows(d.tasks || []); }
    catch (e) { flash((e as Error).message); } finally { setLoading(false); }
  }, [flash]);
  useEffect(() => { load(all); }, [all, load]);
  async function claim(id: string) {
    setBusy(id);
    try { await api(`/api/tasks/${id}/claim`, { method: "POST" }); setRows((r) => r.filter((x) => x.id !== id)); await onClaimed(); flash("Task claimed"); }
    catch (e) { flash((e as Error).message); } finally { setBusy(""); }
  }
  const list = q.trim() ? rows.filter((t) => `${t.owner} ${t.title}`.toLowerCase().includes(q.toLowerCase())) : rows;
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>Claim your tasks</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <p className="lead" style={{ marginBottom: 12 }}>Tasks assigned to you by name that are not yet linked to your account. Claim the ones that are yours; the name is remembered so future tasks link automatically.</p>
          <input type="search" aria-label="Search by name or task" placeholder="Search by name or task…" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginBottom: 8 }} />
          <label className="chkline" style={{ marginBottom: 10 }}><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show all unlinked tasks (find a name that does not match)</label>
          {loading ? <div className="hint">Loading…</div> : !list.length ? <div className="hint">{all ? "No unlinked tasks." : "No likely matches. Tick “Show all” to search every unlinked task."}</div> : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 340, overflowY: "auto" }}>
              {list.map((t) => (
                <div className="prow" key={t.id}>
                  <div className="prow-top">
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{t.title}</div>
                      <div className="hint">Owner label: {t.owner || "-"}{t.productId && productById[t.productId] ? ` · ${productById[t.productId].name}` : ""}</div>
                    </div>
                    <button className="btn primary sm" onClick={() => claim(t.id)} disabled={busy === t.id}>{busy === t.id ? "Claiming…" : "This is me"}</button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------- Report ----------------
function Report({ tasks, activity, dispName, range, setRange, eventText }: { tasks: Task[]; activity: Activity[]; dispName: (id: string | null) => string; range: { from: string; to: string }; setRange: (r: { from: string; to: string }) => void; eventText: (a: Activity) => string; }) {
  const fromT = new Date(range.from + "T00:00:00").getTime(); const toT = new Date(range.to + "T23:59:59.999").getTime();
  const moved = activity.filter((a) => { const ts = new Date(a.ts).getTime(); return ts >= fromT && ts <= toT && a.type !== "product"; });
  const completed = new Set(moved.filter((a) => (a.type === "status" || a.type === "created") && a.toStatus === "COMPLETE").map((a) => a.taskId)).size;
  const createdN = moved.filter((a) => a.type === "created").length;
  const touched = new Set(moved.map((a) => a.taskId));
  const overdueEnd = overdueAt(tasks, range.to, activity);
  const byEntity: Record<string, Record<string, Activity[]>> = {};
  moved.forEach((a) => { const t = tasks.find((x) => x.id === a.taskId); const sr = t?.serviceRequest || "General / no request"; const prod = dispName(t?.productId ?? null); byEntity[sr] = byEntity[sr] || {}; byEntity[sr][prod] = byEntity[sr][prod] || []; byEntity[sr][prod].push(a); });
  return (
    <>
      <div className="rangebar">
        <label htmlFor="fld-report-period-1023">Report period </label>
        <input id="fld-report-period-1023" type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} />
        <span className="hint">to</span>
        <input type="date" aria-label="Report period end" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} />
        <span className="grow" />
        <button className="btn sm" onClick={() => setRange({ from: addDaysYMD(todayYMD(), -6), to: todayYMD() })}>This week</button>
      </div>
      <div className="summary">
        <Tile k="Items that moved" v={touched.size} />
        <Tile k="Completed" v={completed} />
        <Tile k="New tasks" v={createdN} />
        <Tile k="Overdue at period end" v={overdueEnd} color={overdueEnd ? "--s-overdue" : undefined} />
      </div>
      {!moved.length ? <div className="empty"><h3>Nothing moved in this period</h3><p>No status changes or notes between {fmtDate(range.from + "T12:00:00")} and {fmtDate(range.to + "T12:00:00")}.</p></div>
        : Object.keys(byEntity).sort().map((sr) => (
          <div className="rpt-group" key={sr}>
            <h3>{sr.startsWith("General") ? sr : <span className="sr">{sr}</span>}</h3>
            {Object.keys(byEntity[sr]).sort().map((prod) => (
              <div key={prod}>
                <div className="rpt-sub">{prod}</div>
                {byEntity[sr][prod].sort((a, b) => +new Date(a.ts) - +new Date(b.ts)).map((a) => { const t = tasks.find((x) => x.id === a.taskId); const col = a.toStatus || ""; return (
                  <div key={a.id} className="rpt-item" style={{ ["--sc" as string]: col ? `var(${statusMeta(col).colorVar})` : "var(--border)" }}>
                    <div className="line"><b>{t?.title || a.taskTitle || "Task"}</b>{col ? <Chip status={col} /> : null}</div>
                    <div className="ev">{eventText(a)} · {a.author} · {fmtTs(a.ts)}</div>
                  </div>
                ); })}
              </div>
            ))}
          </div>
        ))}
    </>
  );
}
function Tile({ k, v, color }: { k: string; v: number; color?: string }) { return <div className="tile"><div className="k">{k}</div><div className="v tnum" style={color ? { color: `var(${color})` } : undefined}>{v}</div></div>; }

// ---------------- Activity ----------------
function Feed({ activity, tasks }: { activity: Activity[]; tasks: Task[] }) {
  if (!activity.length) return <div className="empty"><h3>No activity yet</h3><p>Status changes and progress notes appear here as the team updates tasks.</p></div>;
  const FEED_CAP = 150;
  const arr = [...activity].sort((a, b) => +new Date(b.ts) - +new Date(a.ts)).slice(0, FEED_CAP);
  return (
    <div className="feed">
      {arr.map((a) => { const t = tasks.find((x) => x.id === a.taskId); const title = t?.title || a.taskTitle || "a task"; const col = a.toStatus || "";
        return (
          <div className="fitem" key={a.id}>
            <span className="fdot" style={{ ["--c" as string]: col ? `var(${statusMeta(col).colorVar})` : "var(--muted)" }} />
            <div className="fbody">
              <div><b>{a.author || "Someone"}</b>{" "}
                {a.type === "created" ? <>created <Chip status={a.toStatus || "NOT_STARTED"} /> on <b>{title}</b></>
                  : a.type === "status" ? <>moved <Chip status={a.toStatus || ""} /> on <b>{title}</b></>
                  : a.type === "note" ? <>noted: {a.content} on <b>{title}</b></>
                  : <>{a.content}</>}
              </div>
              <div className="fmeta">{fmtTs(a.ts)} · {relTime(a.ts)}</div>
            </div>
          </div>
        ); })}
      {activity.length > FEED_CAP ? <div className="hint" style={{ padding: "12px 4px" }}>Showing the latest {FEED_CAP} of {activity.length} events. Use the Weekly report for a specific period.</div> : null}
    </div>
  );
}

// ---------------- Org settings tabs ----------------
type OrgTab = "general" | "members" | "invites" | "alerts";
const ORG_TABS: [OrgTab, string][] = [["general", "General"], ["members", "Members"], ["invites", "Invites"], ["alerts", "Feature alerts"]];
function OrgTabs({ tab, onTab }: { tab: OrgTab; onTab: (t: OrgTab) => void }) {
  // Switching tabs swaps the screen inside the same frame; keep focus on the tab.
  useEffect(() => { document.getElementById(`orgtab-${tab}`)?.focus({ preventScroll: true }); }, [tab]);
  function onKey(e: React.KeyboardEvent<HTMLDivElement>) {
    const keys = ["ArrowRight", "ArrowLeft", "Home", "End"];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const i = ORG_TABS.findIndex(([t]) => t === tab), n = ORG_TABS.length;
    const j = e.key === "Home" ? 0 : e.key === "End" ? n - 1 : (i + (e.key === "ArrowRight" ? 1 : -1) + n) % n;
    onTab(ORG_TABS[j][0]);
  }
  return (
    <div className="orgtabs" role="tablist" aria-label="Org settings sections" onKeyDown={onKey}>
      {ORG_TABS.map(([t, label]) => (
        <button key={t} id={`orgtab-${t}`} type="button" role="tab" aria-selected={tab === t} tabIndex={tab === t ? 0 : -1} className={`orgtab${tab === t ? " on" : ""}`} onClick={() => onTab(t)}>{label}</button>
      ))}
    </div>
  );
}

// ---------------- Products view ----------------
const PSORTS: [string, string][] = [["name", "Name"], ["tasks", "Most tasks"], ["type", "Type"], ["pm", "Manager"]];
function ProductsView(props: { products: Product[]; tasks: Task[]; layout: "cards" | "list"; setLayout: (l: "cards" | "list") => void; sort: string; setSort: (s: string) => void; query: string; setQuery: (q: string) => void; showDecom: boolean; setShowDecom: (b: boolean) => void; canWrite: boolean; canWriteProduct?: (p: Product) => boolean; isAdmin: boolean; onCreate: () => void; onImport: () => void; onSettings: (id: string) => void; onDetail: (id: string) => void; onAdd: (id: string) => void; onDecom: (id: string) => void; }) {
  const { products, tasks, layout, setLayout, sort, setSort, query, setQuery, showDecom, setShowDecom, canWrite, canWriteProduct, isAdmin, onCreate, onImport, onSettings, onDetail, onAdd, onDecom } = props;
  const count = (id: string) => tasks.filter((t) => t.productId === id).length;
  let list = products.filter((p) => (showDecom ? true : !p.decommissioned));
  list = [...list].sort((a, b) => {
    if (sort === "tasks") return count(b.id) - count(a.id) || productDisplay(a).localeCompare(productDisplay(b));
    if (sort === "type") return (a.type || "").localeCompare(b.type || "") || productDisplay(a).localeCompare(productDisplay(b));
    if (sort === "pm") return (a.pm || "").localeCompare(b.pm || "") || productDisplay(a).localeCompare(productDisplay(b));
    return productDisplay(a).localeCompare(productDisplay(b));
  });
  const q = query.toLowerCase();
  if (q) list = list.filter((p) => `${p.name} ${p.type || ""} ${p.pm || ""}`.toLowerCase().includes(q));

  // Per-product write right (team-scoped); falls back to the global flag.
  const canP = (p: Product) => (canWriteProduct ? canWriteProduct(p) : canWrite);
  const actions = (p: Product) => (
    <>
      {!p.decommissioned && canP(p) && <button className="btn sm" onClick={() => onAdd(p.id)}>+ Task</button>}
      {canP(p) && <button className="btn sm" onClick={() => onSettings(p.id)}>Settings</button>}
      {canP(p) && <button className="btn ghost sm" onClick={() => onDecom(p.id)}>{p.decommissioned ? "Recommission" : "Decommission"}</button>}
    </>
  );
  return (
    <>
      <div className="pbar">
        {canWrite && <button className="btn sm" onClick={onCreate}>+ Product</button>}
        {isAdmin && <button className="btn sm" onClick={onImport}>Import</button>}
        <input type="search" aria-label="Filter products" placeholder="Filter products…" value={query} onChange={(e) => setQuery(e.target.value)} style={{ padding: "6px 9px", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", background: "var(--surface)", minWidth: 120 }} />
        <label className="hint" htmlFor="psort">Sort</label>
        <select id="psort" value={sort} onChange={(e) => setSort(e.target.value)} style={{ padding: "6px 9px", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)", background: "var(--surface)" }}>{PSORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        <span className="grow" />
        <label className="chkline"><input type="checkbox" checked={showDecom} onChange={(e) => setShowDecom(e.target.checked)} /> Show decommissioned</label>
        <ViewMenu value={layout} onChange={setLayout} />
      </div>
      {!list.length ? (
        <div className="empty"><h3>{products.length ? "No products to show" : "No products yet"}</h3><p>{products.length ? "Toggle “Show decommissioned” or clear the filter." : "Add your first product with + Product. Every task lives under a product."}</p></div>
      ) : layout === "cards" ? (
        <div className="pgrid">
          {list.map((p) => { const n = count(p.id); return (
            <div key={p.id} className={`pcard${p.decommissioned ? " decom" : ""}${newLevel(p.createdAt) ? " isnew" : ""}`} style={{ ["--new" as string]: newLevel(p.createdAt) || undefined }}>
              <button className="pname-btn" onClick={() => onDetail(p.id)} title="View tasks">{productDisplay(p)}</button>
              <div className="pmeta">Manager: {p.pm || "unassigned"}{p.type ? <> · <span className="ptag" style={{ margin: 0 }}>{p.type}</span></> : null}</div>
              <div className="pmeta tnum">{n} task{n === 1 ? "" : "s"}{p.decommissioned ? <span className="decbadge">Decommissioned</span> : null}</div>
              <div className="pacts">{actions(p)}</div>
            </div>
          ); })}
        </div>
      ) : (
        <div className="plist">
          {list.map((p) => { const n = count(p.id); return (
            <div key={p.id} className={`prowx${p.decommissioned ? " decom" : ""}${newLevel(p.createdAt) ? " isnew" : ""}`} style={{ ["--new" as string]: newLevel(p.createdAt) || undefined }}>
              <div style={{ flex: 1, minWidth: 140 }}>
                <div><button className="pname-btn" onClick={() => onDetail(p.id)} title="View tasks">{productDisplay(p)}</button>{p.decommissioned ? <span className="decbadge">Decommissioned</span> : null}</div>
                <div className="hint">Manager: {p.pm || "unassigned"} · {n} task{n === 1 ? "" : "s"}</div>
              </div>
              {actions(p)}
            </div>
          ); })}
        </div>
      )}
    </>
  );
}

function ProductDetail({ product, tasks, activity, asOf, canWrite, onClose, onOpenTask, onBoard, onAdd, onSettings }: { product: Product; tasks: Task[]; activity: Activity[]; asOf: string; canWrite: boolean; onClose: () => void; onOpenTask: (id: string) => void; onBoard: () => void; onAdd: () => void; onSettings: () => void; }) {
  const hl = useHl();
  const list = [...tasks].sort((a, b) => { const ea = effectiveStatus(a, asOf || null, activity), eb = effectiveStatus(b, asOf || null, activity); return statusRank(ea) - statusRank(eb) || (a.dueDate || "").localeCompare(b.dueDate || ""); });
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="drawer open" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{productDisplay(product)}</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <div className="kv" style={{ marginBottom: 12 }}>
            <span className="k">Manager</span><span className="v">{product.pm || "unassigned"}</span>
            <span className="k">Type</span><span className="v">{product.type || "-"}</span>
            <span className="k">Tasks</span><span className="v tnum">{list.length}</span>
            {product.decommissioned ? <><span className="k">Status</span><span className="v"><span className="decbadge" style={{ margin: 0 }}>Decommissioned</span></span></> : null}
          </div>
          <div style={{ marginBottom: 14, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button className="btn sm" onClick={onBoard}>View product board</button>
            {!product.decommissioned && canWrite && <button className="btn primary sm" onClick={onAdd}>+ Task in this product</button>}
            {canWrite && <button className="btn sm" onClick={onSettings}>Settings</button>}
          </div>
          {!list.length ? (
            <div className="empty" style={{ padding: "30px 10px" }}><h3>No tasks under this product yet</h3><p>{product.decommissioned ? "This product is decommissioned." : "Add the first task with the button above. It shows on the Board too."}</p></div>
          ) : (
            <div className="pdlist">
              {list.map((t) => { const e = effectiveStatus(t, asOf || null, activity); const c = hl.color(t.id); return (
                <div key={t.id} className={`pdtask${newLevel(t.createdAt) ? " isnew" : ""}${c ? " hl" : ""}`} style={{ ["--new" as string]: newLevel(t.createdAt) || undefined, ["--sc" as string]: `var(${statusMeta(e.status).colorVar})`, ...(c ? { ["--hl" as string]: c } : {}) }} onClick={() => onOpenTask(t.id)}>
                  <div className="pdtask-top"><button type="button" className="title cardopen" title={t.title}>{t.title}</button><span className="tt-actions"><PrBadge t={t} /><HighlightDot color={c} name={hl.name(t.id)} onClick={(ev) => hl.open(t.id, ev)} /></span></div>
                  <div style={{ marginTop: 6 }}><StatusChips e={e} /></div>
                  {t.context ? <div className="ctxpreview">{t.context}</div> : null}
                  <CardMeta t={t} e={e} />
                </div>
              ); })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------- Task modal ----------------
// Past this many characters a new task's title no longer fits a card's two lines.
const LONG_TITLE = 70;
function TaskModal({ editing, preProduct, preStatus, products, teamOptions, people, registered, srList, tasks, members = [], isAdmin = false, ownerMode = false, meName = "", pickProducts, involvedIds, onClose, onAddTeam, onSaved }: {
  editing: Task | null; preProduct: string | null; preStatus: StatusKey | null; products: Product[]; teamOptions: string[]; people: string[]; registered: Set<string>; srList: string[]; tasks: Task[]; members?: PresenceMember[]; isAdmin?: boolean;
  ownerMode?: boolean; meName?: string; pickProducts?: Product[]; involvedIds?: Set<string>;
  onClose: () => void; onAddTeam: (name: string) => Promise<string[]>; onSaved: (msg: string) => void;
}) {
  // Owners/reviewers can create against any active product; everyone else uses the
  // product list they were given.
  const productSource = ownerMode && pickProducts ? pickProducts : products;
  const liveProducts = productSource.filter((p) => !p.decommissioned || (editing && editing.productId === p.id));
  const ownerTeam = (name: string) => { let best: Task | null = null; tasks.forEach((t) => { if (t.owner === name) { if (!best || new Date(t.createdAt) > new Date(best.createdAt)) best = t; } }); return best ? (best as Task).team : ""; };

  const [srMode, setSrMode] = useState<"none" | "existing" | "new">(editing?.serviceRequest ? "existing" : "none");
  const [srExisting, setSrExisting] = useState(editing?.serviceRequest || srList[0] || "");
  const [srNew, setSrNew] = useState("");
  const [title, setTitle] = useState(editing?.title || "");
  const [context, setContext] = useState(editing?.context || "");
  const [productId, setProductId] = useState(editing?.productId || preProduct || liveProducts[0]?.id || "");
  const [ownerSel, setOwnerSel] = useState(editing?.owner || "");
  const [ownerPicker, setOwnerPicker] = useState<null | "members" | "new">(null);
  const [linkedLabels, setLinkedLabels] = useState<string[]>([]);
  const [reviewerSel, setReviewerSel] = useState(editing?.reviewer || "");
  const [reviewerNew, setReviewerNew] = useState("");
  const [team, setTeam] = useState(editing?.team || teamOptions[0] || "");
  const [teamTouched, setTeamTouched] = useState(!!editing);
  const [teams, setTeams] = useState(teamOptions);
  const [showTeamAdd, setShowTeamAdd] = useState(false);
  const [teamNew, setTeamNew] = useState("");
  const [priority, setPriority] = useState(editing ? priorityOf(editing) : 2);
  const [status, setStatus] = useState<StatusKey>(preStatus || editing?.status || "IN_PROGRESS");
  const [start, setStart] = useState(isoToYMD(editing?.startDate));
  const [due, setDue] = useState(isoToYMD(editing?.dueDate));
  const [blocker, setBlocker] = useState(editing?.blocker || "");
  const [err, setErr] = useState("");
  const [errField, setErrField] = useState("");
  const [busy, setBusy] = useState(false);
  const lockProduct = !editing && !!preProduct;
  // A validation error names the field at fault: focus it and mark it invalid so
  // the message is seen and announced, not left below the fold (WCAG 3.3.1).
  function fail(msg: string, field: string) {
    setErr(msg); setErrField(field);
    requestAnimationFrame(() => { const el = document.getElementById(field); if (el) { el.focus(); el.scrollIntoView({ block: "center" }); } });
  }
  useEffect(() => {
    const el = errField ? document.getElementById(errField) : null;
    if (!el) return;
    el.setAttribute("aria-invalid", "true"); el.setAttribute("aria-describedby", "tm-err");
    return () => { el.removeAttribute("aria-invalid"); el.removeAttribute("aria-describedby"); };
  }, [errField]);
  const [confirmExit, setConfirmExit] = useState(false);
  const longTitle = !editing && title.trim().length > LONG_TITLE;

  // Owner choices: people with an account first, then names typed on tasks that
  // have no account yet. A name linked from the picker counts as on ProdBoard.
  const memberNames = useMemo(() => [...members.map((m) => m.name)].sort((a, b) => a.localeCompare(b)), [members]);
  const isRegistered = (n: string) => { const k = n.trim().toLowerCase(); return registered.has(k) || linkedLabels.includes(k) || memberNames.some((m) => m.trim().toLowerCase() === k); };
  const namedOnly = people.filter((o) => !memberNames.some((m) => m.trim().toLowerCase() === o.trim().toLowerCase()));
  const ownerListed = !!ownerSel && (memberNames.includes(ownerSel) || namedOnly.includes(ownerSel));

  async function commitTeam() {
    const nm = teamNew.trim(); if (!nm) return;
    const next = await onAddTeam(nm); setTeams(next); setTeam(nm); setTeamTouched(true); setTeamNew(""); setShowTeamAdd(false);
  }
  async function save() {
    const owner = ownerMode ? meName : ownerSel.trim();
    const reviewer = reviewerSel === "__new__" ? reviewerNew.trim() : reviewerSel;
    const sr = srMode === "existing" ? srExisting : srMode === "new" ? srNew.trim() : "";
    if (!title.trim()) return fail("Give the task a title.", "fld-task-outcome");
    if (!productId) return fail("Pick a product.", "fld-product");
    if (!owner) return fail("Pick or add an owner.", "fld-owner-1288");
    if (!team) return fail("Pick a team / function.", "fld-team-function-1307");
    if (status !== "NOT_STARTED" && (!start || !due)) return fail("A start date and due date are required unless the task is Not started.", !start ? "fld-start-date" : "fld-due-date");
    if (status === "BLOCKED" && !blocker.trim()) return fail("A blocked task needs a reason. Fill in the blocker.", "fld-blocker");
    setErr(""); setErrField(""); setBusy(true);
    const body = { title, context, productId, owner, reviewer, team, priority, status, startDate: start, dueDate: due, serviceRequest: sr, blocker };
    try {
      if (editing) { await api(`/api/tasks/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) }); onSaved("Task updated"); }
      else { await api("/api/tasks", { method: "POST", body: JSON.stringify(body) }); onSaved("Task created"); }
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }

  // Unsaved input guard: compare to the task being edited, or any typed content for a new task.
  const reviewerVal = reviewerSel === "__new__" ? reviewerNew.trim() : reviewerSel;
  const dirty = editing
    ? (title !== (editing.title || "") || context !== (editing.context || "") || blocker !== (editing.blocker || "") || isoToYMD(editing.startDate) !== start || isoToYMD(editing.dueDate) !== due || status !== editing.status || priority !== priorityOf(editing) || (ownerSel && ownerSel !== editing.owner) || reviewerVal !== (editing.reviewer || ""))
    : (!!title.trim() || !!context.trim() || !!blocker.trim() || !!srNew.trim() || !!due || !!ownerSel || !!reviewerVal);
  function requestClose() { if (dirty && !busy) setConfirmExit(true); else onClose(); }

  return (
    <>
      <div className="scrim" onClick={requestClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{editing ? "Edit task" : "New task"}</h2><button className="iconbtn" onClick={requestClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <div className="field">
            <span className="flabel" id="fld-sr-label">Service request</span>
            <div className="segmented" role="group" aria-labelledby="fld-sr-label">
              <button type="button" aria-pressed={srMode === "none"} onClick={() => setSrMode("none")}>No request</button>
              <button type="button" aria-pressed={srMode === "existing"} onClick={() => setSrMode("existing")}>Existing request</button>
              <button type="button" aria-pressed={srMode === "new"} onClick={() => setSrMode("new")}>New request</button>
            </div>
            {srMode === "existing" && <div style={{ marginTop: 8 }}><select value={srExisting} onChange={(e) => setSrExisting(e.target.value)} style={{ width: "100%" }}>{srList.length ? srList.map((s) => <option key={s} value={s}>{s}</option>) : <option value="">No existing requests yet</option>}</select></div>}
            {srMode === "new" && <div style={{ marginTop: 8 }}><input value={srNew} onChange={(e) => setSrNew(e.target.value)} placeholder="e.g. SR-120 New service request" /></div>}
            <div className="hint" style={{ marginTop: 4 }}>A request can have several tasks. Group them under the same request.</div>
          </div>
          <div className="field req"><label htmlFor="fld-task-outcome">Task (outcome)</label><input id="fld-task-outcome" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Ship USSD airtime purchase flow" aria-describedby={longTitle ? "tm-longtitle" : undefined} />
            <div role="status">{longTitle ? <div className="hint" id="tm-longtitle" style={{ marginTop: 4 }}>This is a long title, and cards show only two lines. Consider moving the detail to Context below.</div> : null}</div>
          </div>
          <div className="field"><label htmlFor="fld-context-optional">Context (optional)</label><textarea id="fld-context-optional" value={context} onChange={(e) => setContext(e.target.value)} rows={3} placeholder="A short intro so stakeholders understand what this task is about and why it matters" /></div>
          <div className="field req"><label htmlFor="fld-product">Product</label><select id="fld-product" value={productId} disabled={lockProduct} onChange={(e) => setProductId(e.target.value)}>{liveProducts.length ? [...liveProducts].sort((a, b) => productOption(a).localeCompare(productOption(b))).map((p) => <option key={p.id} value={p.id}>{productOption(p)}</option>) : <option value="">No products yet</option>}</select>
            {ownerMode ? (involvedIds && productId && involvedIds.has(productId)
              ? <div className="ownerbadge on" style={{ marginTop: 6 }}>You work on this product, so this task goes live right away.</div>
              : <div className="ownerbadge off" style={{ marginTop: 6 }}>New product for you. A manager will approve this task before others can see it.</div>) : null}
          </div>
          <div className="two">
            {ownerMode ? (
              <div className="field"><span className="flabel">Owner</span><div className="hint" style={{ paddingTop: 7 }}>You ({meName})</div></div>
            ) : (
            <div className="field req"><label htmlFor="fld-owner-1288">Owner</label>
              <div style={{ display: "flex", gap: 6 }}>
                <select id="fld-owner-1288" style={{ flex: 1, minWidth: 0 }} value={ownerSel} onChange={(e) => { const v = e.target.value; if (v === "__browse__") setOwnerPicker("members"); else if (v === "__new__") setOwnerPicker("new"); else setOwnerSel(v); }}>
                  <option value="">Select owner</option>
                  {ownerSel && !ownerListed ? <option value={ownerSel}>{ownerSel}</option> : null}
                  {memberNames.length ? <optgroup label="On ProdBoard">{memberNames.map((o) => <option key={`m-${o}`} value={o}>{o}</option>)}</optgroup> : null}
                  {namedOnly.length ? <optgroup label="Named only (no account yet)">{namedOnly.map((o) => <option key={`n-${o}`} value={o}>{o}</option>)}</optgroup> : null}
                  <option value="__browse__">Browse people in your organization…</option>
                  <option value="__new__">+ Add new owner</option>
                </select>
                <button type="button" className="btn sm" onClick={() => setOwnerPicker("members")} title="Browse people in your organization">Browse</button>
              </div>
              {ownerSel ? (
                isRegistered(ownerSel)
                  ? <div className="ownerbadge on">On ProdBoard</div>
                  : <div className="ownerbadge off">Not on ProdBoard yet · invite them{isAdmin ? ", or link this name to an account from Browse" : ""}</div>
              ) : null}
            </div>
            )}
            <div className="field req"><label htmlFor="fld-team-function-1307">Team / function</label>
              <select id="fld-team-function-1307" value={team} onChange={(e) => { setTeam(e.target.value); setTeamTouched(true); }}>{teams.map((t) => <option key={t} value={t}>{t}</option>)}</select>
              <div style={{ marginTop: 6 }}><button type="button" className="btn ghost sm" onClick={() => setShowTeamAdd((s) => !s)}>+ Team</button></div>
              {showTeamAdd && <div style={{ marginTop: 6, display: "flex", gap: 6 }}><input value={teamNew} onChange={(e) => setTeamNew(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commitTeam(); } }} placeholder="New team name" /><button type="button" className="btn sm" onClick={commitTeam}>Add</button></div>}
            </div>
          </div>
          <div className="two">
            <div className="field"><label htmlFor="fld-priority">Priority</label><select id="fld-priority" value={priority} onChange={(e) => setPriority(Number(e.target.value))}><option value={1}>Level 1 (most important)</option><option value={2}>Level 2</option><option value={3}>Level 3 (least important)</option></select></div>
            <div className="field"><label htmlFor="fld-status">Status</label><select id="fld-status" value={status} onChange={(e) => setStatus(e.target.value as StatusKey)}>{EDIT_STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}</select></div>
          </div>
          <div className="field"><label htmlFor="fld-second-reviewer-optional-1317">Second reviewer <span className="hint">(optional)</span></label>
            <select id="fld-second-reviewer-optional-1317" value={reviewerSel} onChange={(e) => setReviewerSel(e.target.value)}>
              <option value="">No reviewer</option>
              {reviewerSel && reviewerSel !== "__new__" && !people.some((o) => o === reviewerSel) ? <option value={reviewerSel}>{reviewerSel}</option> : null}
              {people.map((o) => { const reg = registered.has(o.trim().toLowerCase()); return <option key={o} value={o}>{reg ? `• ${o}` : o}</option>; })}
              <option value="__new__">+ Add new reviewer</option>
            </select>
            {reviewerSel && reviewerSel !== "__new__" ? (
              registered.has(reviewerSel.trim().toLowerCase())
                ? <div className="ownerbadge on">On ProdBoard</div>
                : <div className="ownerbadge off">Not on ProdBoard yet · invite them so they can review it</div>
            ) : null}
            {reviewerSel === "__new__" && <div style={{ marginTop: 6 }}><input value={reviewerNew} onChange={(e) => setReviewerNew(e.target.value)} placeholder="New reviewer name" /></div>}
            <div className="hint" style={{ marginTop: 4 }}>A reviewer sees this task in My reviews, can post review notes, and is notified when it is ready for review. Links to their account automatically once they are on ProdBoard.</div>
          </div>
          <div className="two">
            <div className={status !== "NOT_STARTED" ? "field req" : "field"}><label htmlFor="fld-start-date">Start date{status === "NOT_STARTED" ? <span className="hint"> (optional)</span> : null}</label><input id="fld-start-date" type="date" value={start} onChange={(e) => setStart(e.target.value)} /></div>
            <div className={status !== "NOT_STARTED" ? "field req" : "field"}><label htmlFor="fld-due-date">Due date{status === "NOT_STARTED" ? <span className="hint"> (optional)</span> : null}</label><input id="fld-due-date" type="date" value={due} onChange={(e) => setDue(e.target.value)} /></div>
          </div>
          {status === "NOT_STARTED" ? <div className="hint" style={{ marginTop: -4 }}>Not started tasks can skip dates. You will be asked to set them when the task moves to In progress.</div> : null}
          <div className={status === "BLOCKED" ? "field req" : "field"}><label htmlFor="fld-blocker">Blocker{status === "BLOCKED" ? " (required)" : " (optional)"}</label><input id="fld-blocker" value={blocker} onChange={(e) => setBlocker(e.target.value)} placeholder={status === "BLOCKED" ? "why it is blocked and what it is waiting on" : "why it is stuck, if it is"} /></div>
        </div>
        <div className="dfoot">{err && <div className="err dfoot-err" id="tm-err" role="alert">{err}</div>}<button className="btn" onClick={requestClose}>Cancel</button><button className="btn primary" onClick={save} disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Create task"}</button></div>
      </div>
      {ownerPicker && <OwnerPicker initialTab={ownerPicker} current={ownerSel} onClose={() => setOwnerPicker(null)}
        onPick={(name) => { setOwnerSel(name); setOwnerPicker(null); if (!teamTouched && !editing) { const t = ownerTeam(name); if (t) setTeam(t); } }}
        onLinked={(label) => setLinkedLabels((cur) => [...cur, label.trim().toLowerCase()])} />}
      {confirmExit && <ConfirmExit what={editing ? `your changes to “${editing.title}”` : "this new task"} saving={busy} onSave={() => { setConfirmExit(false); save(); }} onDiscard={onClose} onCancel={() => setConfirmExit(false)} />}
    </>
  );
}

// ---------------- Task drawer ----------------
// ---------------- Owner picker ----------------
// Opened from the task form's Owner field. Pick someone who already has an
// account, reuse a name typed on other tasks, or add a new name. Admins can also
// link a named owner to an existing account, which links all their tasks.
type OwnerDir = { members: { id: string; name: string; email: string; aliases: string[] }[]; named: { label: string; count: number }[]; canLink: boolean };
const initialsOf = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0] || "").join("").toUpperCase() || "?";

function OwnerPicker({ initialTab, current, onClose, onPick, onLinked }: {
  initialTab: "members" | "new"; current: string; onClose: () => void; onPick: (name: string) => void; onLinked: (label: string) => void;
}) {
  const [dir, setDir] = useState<OwnerDir | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [tab, setTab] = useState<"members" | "named" | "new">(initialTab);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState(current || "");
  const [newName, setNewName] = useState("");
  const [linkFor, setLinkFor] = useState<string | null>(null);
  const [linkTo, setLinkTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [err, setErr] = useState("");

  const load = useCallback(async () => {
    try { setDir(await api("/api/owners")); setLoadErr(""); } catch (e) { setLoadErr((e as Error).message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const ql = q.trim().toLowerCase();
  const members = (dir?.members || []).filter((m) => !ql || m.name.toLowerCase().includes(ql) || m.email.toLowerCase().includes(ql) || m.aliases.some((a) => a.toLowerCase().includes(ql)));
  const named = (dir?.named || []).filter((n) => !ql || n.label.toLowerCase().includes(ql));

  // A typed new name that is really someone already here.
  const nn = newName.trim().toLowerCase();
  const memberMatch = nn ? dir?.members.find((m) => m.name.toLowerCase() === nn || m.email.toLowerCase() === nn || m.aliases.some((a) => a.toLowerCase() === nn)) : undefined;
  const namedMatch = nn ? dir?.named.find((n) => n.label.toLowerCase() === nn) : undefined;
  const chosen = tab === "new" ? (memberMatch ? memberMatch.name : namedMatch ? namedMatch.label : newName.trim()) : pick;

  function save() { if (chosen) onPick(chosen); }

  async function link(label: string) {
    if (!linkTo) return;
    setBusy(true); setErr(""); setNote("");
    try {
      const r = await api("/api/owners", { method: "POST", body: JSON.stringify({ label, userId: linkTo }) });
      const n = (r.owned || 0) + (r.reviewed || 0);
      setNote(`Linked “${label}” to ${r.userName}. ${n} task${n === 1 ? "" : "s"} now show in their account.`);
      onLinked(label); setLinkFor(null); setLinkTo(""); setPick(label); setTab("members");
      await load();
    } catch (e) { setErr((e as Error).message); }
    setBusy(false);
  }

  const total = { members: dir?.members.length ?? 0, named: dir?.named.length ?? 0 };

  return (
    <div className="pickwrap" onClick={onClose}>
      <div className="pickbox" role="dialog" aria-modal="true" aria-label="Choose an owner" onClick={(e) => e.stopPropagation()}>
        <div className="dhead"><h2>Choose an owner</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="pickhead">
          <div className="segmented" style={{ display: "flex" }}>
            <button type="button" style={{ flex: 1 }} aria-pressed={tab === "members"} onClick={() => setTab("members")}>On ProdBoard{dir ? ` (${total.members})` : ""}</button>
            <button type="button" style={{ flex: 1 }} aria-pressed={tab === "named"} onClick={() => setTab("named")}>Named only{dir ? ` (${total.named})` : ""}</button>
            <button type="button" style={{ flex: 1 }} aria-pressed={tab === "new"} onClick={() => setTab("new")}>+ New name</button>
          </div>
          {tab !== "new" && <input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={tab === "members" ? "Search by name or email" : "Search names"} />}
        </div>
        <div className="dbody pickbody">
          {note && <div className="ownerbadge on" style={{ marginTop: 0, marginBottom: 8 }}>{note}</div>}
          {err && <div className="err" role="alert" style={{ marginBottom: 8 }}>{err}</div>}
          {loadErr ? <div className="err" role="alert">{loadErr}</div> : !dir ? <div className="hint">Loading people…</div> : tab === "members" ? (
            <>
              <div className="hint" style={{ marginBottom: 6 }}>People with a ProdBoard account in your organization. The task shows up in their My tasks.</div>
              {members.length === 0 ? (
                <div className="hint" style={{ padding: 10 }}>No one matches. <button type="button" className="linkbtn" onClick={() => { setNewName(q); setTab("new"); }}>Add “{q || "a new name"}” instead</button></div>
              ) : (
                <div className="picklist">
                  {members.map((m) => (
                    <button type="button" key={m.id} className="pickrow" aria-pressed={pick === m.name || m.aliases.includes(pick)} onClick={() => setPick(m.name)} onDoubleClick={() => onPick(m.name)}>
                      <span className="pickav">{initialsOf(m.name)}</span>
                      <span className="pickmain"><span className="pickname">{m.name}</span><span className="picksub">{m.email}{m.aliases.length ? ` · also “${m.aliases.join("”, “")}”` : ""}</span></span>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : tab === "named" ? (
            <>
              <div className="hint" style={{ marginBottom: 6 }}>Names typed on tasks that are not linked to an account yet.{dir.canLink ? " Link one to an account so every task under that name moves to the right person." : " An admin can link these to accounts."}</div>
              {named.length === 0 ? <div className="hint" style={{ padding: 10 }}>{total.named ? "No names match." : "Every owner name is linked to an account."}</div> : (
                <div className="picklist">
                  {named.map((n) => (
                    <div key={n.label}>
                      <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <button type="button" className="pickrow" style={{ flex: 1 }} aria-pressed={pick === n.label} onClick={() => setPick(n.label)} onDoubleClick={() => onPick(n.label)}>
                          <span className="pickav muted">{initialsOf(n.label)}</span>
                          <span className="pickmain"><span className="pickname">{n.label}</span><span className="picksub">{n.count} task{n.count === 1 ? "" : "s"} · no account</span></span>
                        </button>
                        {dir.canLink && linkFor !== n.label && <button type="button" className="btn ghost sm" onClick={() => { setLinkFor(n.label); setLinkTo(""); setErr(""); }}>Link to account</button>}
                      </div>
                      {dir.canLink && linkFor === n.label && (
                        <div className="picklink">
                          <select value={linkTo} onChange={(e) => setLinkTo(e.target.value)} style={{ flex: 1, minWidth: 0 }} autoFocus>
                            <option value="">Choose the account for “{n.label}”…</option>
                            {dir.members.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.email}</option>)}
                          </select>
                          <button type="button" className="btn primary sm" disabled={!linkTo || busy} onClick={() => link(n.label)}>{busy ? "Linking…" : "Link"}</button>
                          <button type="button" className="btn ghost sm" onClick={() => setLinkFor(null)}>Cancel</button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="fld-new-owner-name-1472">New owner name</label>
              <input id="fld-new-owner-name-1472" autoFocus value={newName} onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && chosen) { e.preventDefault(); save(); } }} placeholder="e.g. Ada Obi, or a team like Marketing" />
              {memberMatch ? <div className="ownerbadge on">{memberMatch.name} is already on ProdBoard ({memberMatch.email}). Saving uses their account.</div>
                : namedMatch ? <div className="ownerbadge off">“{namedMatch.label}” is already on {namedMatch.count} task{namedMatch.count === 1 ? "" : "s"}. Saving reuses that name.</div>
                : <div className="hint" style={{ marginTop: 4 }}>Check On ProdBoard first so you do not create a duplicate. A new name stays unlinked until they join or an admin links it.</div>}
            </div>
          )}
        </div>
        <div className="dfoot">
          <span className="hint" style={{ marginRight: "auto", alignSelf: "center", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{chosen ? <>Owner: <b>{chosen}</b></> : "Nothing selected"}</span>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={!chosen}>Save</button>
        </div>
      </div>
    </div>
  );
}

function TaskDrawer({ task, activity, dispName, asOf, canWrite, ownerActing, reviewerActing, meId, meName, members, onClose, onEdit, onPosted }: { task: Task; activity: Activity[]; dispName: (id: string | null) => string; asOf: string; canWrite: boolean; ownerActing: boolean; reviewerActing: boolean; meId: string; meName: string; members: PresenceMember[]; onClose: () => void; onEdit: (t: Task) => void; onPosted: (msg: string) => void; }) {
  const e = effectiveStatus(task, asOf || null, activity);
  const hist = activity.filter((a) => a.taskId === task.id).sort((a, b) => +new Date(b.ts) - +new Date(a.ts));
  const [status, setStatus] = useState<StatusKey>(task.status);
  const [note, setNote] = useState(""); const [blocker, setBlocker] = useState(task.blocker || "");
  const [context, setContext] = useState(task.context || "");
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  const [confirmExit, setConfirmExit] = useState(false);
  const [confirmPost, setConfirmPost] = useState(false);
  const [confirmMarkDone, setConfirmMarkDone] = useState(false);
  const contextDirty = context.trim() !== (task.context || "").trim();
  const postDirty = status !== task.status || !!note.trim() || blocker.trim() !== (task.blocker || "");
  const dirty = contextDirty || postDirty;
  function histText(a: Activity) {
    if (a.type === "created") return `Created as ${a.toStatus ? statusMeta(a.toStatus).label : ""}`;
    if (a.type === "status") return `Status to ${a.toStatus ? statusMeta(a.toStatus).label : ""}${a.fromStatus ? ` (from ${statusMeta(a.fromStatus).label})` : ""}`;
    if (a.type === "note") return `Note: ${a.content || ""}`;
    return a.content || "Updated";
  }
  async function doSaveContext() { await api(`/api/tasks/${task.id}`, { method: "PATCH", body: JSON.stringify({ context }) }); }
  async function doPost() { await api(`/api/tasks/${task.id}/updates`, { method: "POST", body: JSON.stringify({ status, note, blocker }) }); }
  const statusChanging = status !== task.status;
  async function reallyPost() {
    setErr(""); setBusy(true);
    try { await doPost(); setNote(""); onPosted("Update posted"); onClose(); }
    catch (ex) { setErr((ex as Error).message); setBusy(false); setConfirmPost(false); }
  }
  function post() {
    if (!postDirty) return setErr("Nothing to post. Change the status, add a note, or edit the blocker.");
    // Confirm before a status move; a plain note/blocker edit posts straight away.
    if (statusChanging) { setErr(""); setConfirmPost(true); return; }
    reallyPost();
  }
  async function saveContext() {
    if (!contextDirty) return;
    setErr(""); setBusy(true);
    try { await doSaveContext(); onPosted(task.context ? "Context updated" : "Context added"); }
    catch (ex) { setErr((ex as Error).message); } finally { setBusy(false); }
  }
  // Clicking outside or ✕ with unsaved input asks before discarding.
  function requestClose() { if (dirty) setConfirmExit(true); else onClose(); }
  async function saveAndExit() {
    setErr(""); setBusy(true);
    try {
      if (contextDirty) await doSaveContext();
      if (postDirty) await doPost();
      onPosted("Update saved"); onClose();
    } catch (ex) { setErr((ex as Error).message); setBusy(false); setConfirmExit(false); }
  }

  // Owner / confirmation workflow.
  const iAmOwner = task.ownerUserId === meId;
  const iAmReviewer = task.reviewerUserId === meId;
  const awaiting = !!task.ownerDoneAt;
  const [ownerNote, setOwnerNote] = useState("");
  const [reviewerNote, setReviewerNote] = useState("");
  const [sendBackOpen, setSendBackOpen] = useState(false);
  const [sendBackText, setSendBackText] = useState("");
  const [assignTo, setAssignTo] = useState("");
  async function run(fn: () => Promise<void>, okMsg: string) {
    setErr(""); setBusy(true);
    try { await fn(); onPosted(okMsg); onClose(); } catch (ex) { setErr((ex as Error).message); setBusy(false); }
  }
  const ownerMarkDone = () => run(async () => { await api(`/api/tasks/${task.id}/owner-done`, { method: "POST", body: JSON.stringify({ note: ownerNote.trim() || undefined }) }); }, "Marked done, awaiting confirmation");
  const ownerPostNote = () => { if (!ownerNote.trim()) { setErr("Add a note first."); return; } run(async () => { await api(`/api/tasks/${task.id}/updates`, { method: "POST", body: JSON.stringify({ note: ownerNote }) }); }, "Note posted"); };
  const reviewerPostNote = () => { if (!reviewerNote.trim()) { setErr("Add a note first."); return; } run(async () => { await api(`/api/tasks/${task.id}/updates`, { method: "POST", body: JSON.stringify({ note: `Review: ${reviewerNote.trim()}` }) }); }, "Review note posted"); };
  const confirmDone = () => run(async () => { await api(`/api/tasks/${task.id}/confirm`, { method: "POST", body: JSON.stringify({}) }); }, "Confirmed complete");
  const doSendBack = () => { if (!sendBackText.trim()) { setErr("Add a comment for the owner."); return; } run(async () => { await api(`/api/tasks/${task.id}/send-back`, { method: "POST", body: JSON.stringify({ comment: sendBackText }) }); }, "Sent back to owner"); };
  const assignOwner = () => { if (!assignTo) return; run(async () => { await api(`/api/tasks/${task.id}/assign`, { method: "POST", body: JSON.stringify({ userId: assignTo }) }); }, "Owner linked to account"); };
  // Approval workflow for owner-created tasks.
  const iCreated = iAmOwner && task.createdBy === meName;
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectText, setRejectText] = useState("");
  const approveTask = () => run(async () => { await api(`/api/tasks/${task.id}/approve`, { method: "POST", body: JSON.stringify({}) }); }, "Task approved");
  const rejectTask = () => { if (!rejectText.trim()) { setErr("Add a comment for the creator."); return; } run(async () => { await api(`/api/tasks/${task.id}/reject`, { method: "POST", body: JSON.stringify({ comment: rejectText }) }); }, "Sent back to the creator"); };

  return (
    <>
      <div className="scrim" onClick={requestClose} />
      <div className="drawer open" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{task.title}</h2><button className="iconbtn" onClick={requestClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <div style={{ marginBottom: 12, display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}><StatusChips e={e} />{task.pending ? <span className="awaitpill">Pending approval</span> : null}{awaiting ? <span className="awaitpill">Awaiting confirmation{task.ownerDoneBy ? ` · ${task.ownerDoneBy}` : ""}</span> : null}{asOf ? <span className="hint">as of {fmtDate(asOf + "T12:00:00")}</span> : null}</div>
          {canWrite && task.pending && (
            <div className="confirmbox-inline">
              <div style={{ fontWeight: 600, marginBottom: 2 }}>New task awaiting your approval</div>
              <div className="hint" style={{ marginBottom: 8 }}>{task.createdBy || "An owner"} created this under {dispName(task.productId)}, a product new to them. Approve to make it visible to everyone, or send it back with a note.</div>
              {!rejectOpen ? (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button className="btn primary sm" onClick={approveTask} disabled={busy}>Approve</button>
                  <button className="btn ghost sm" onClick={() => setRejectOpen(true)} disabled={busy}>Send back</button>
                </div>
              ) : (
                <div className="field" style={{ margin: 0 }}>
                  <label htmlFor="fld-comment-for-the-creator--1584">Comment for the creator (required)</label>
                  <textarea id="fld-comment-for-the-creator--1584" value={rejectText} onChange={(e2) => setRejectText(e2.target.value)} placeholder="what needs to change (e.g. wrong product)" rows={2} />
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 6 }}>
                    <button className="btn ghost sm" onClick={() => { setRejectOpen(false); setRejectText(""); }}>Cancel</button>
                    <button className="btn primary sm" onClick={rejectTask} disabled={busy}>Send back</button>
                  </div>
                </div>
              )}
            </div>
          )}
          {iCreated && task.pending && (ownerActing || reviewerActing) && (
            <div className="confirmbox-inline">
              <div style={{ fontWeight: 600, marginBottom: 2 }}>Pending approval</div>
              <div className="hint" style={{ marginBottom: 8 }}>This task is on a product new to you, so a manager will approve it before others can see it. You can edit it, for example to move it to the right product.</div>
              <div style={{ display: "flex", justifyContent: "flex-end" }}><button className="btn sm" onClick={() => onEdit(task)} disabled={busy}>Edit details</button></div>
            </div>
          )}
          {canWrite ? (
            <div className="ctxbox">
              <div className="ctxlabel">Context <span className="hint" style={{ textTransform: "none", letterSpacing: 0 }}>· optional, for stakeholders</span></div>
              <textarea value={context} onChange={(e2) => setContext(e2.target.value)} rows={3} placeholder="A short intro so stakeholders understand what this task is about and why it matters" style={{ width: "100%", marginTop: 6 }} />
              {contextDirty && <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 6 }}><button className="btn primary sm" onClick={saveContext} disabled={busy}>{busy ? "Saving…" : "Save context"}</button></div>}
            </div>
          ) : task.context ? (
            <div className="ctxbox"><div className="ctxlabel">Context</div><div className="ctxbody">{task.context}</div></div>
          ) : null}
          <div className="kv">
            <span className="k">Product</span><span className="v">{dispName(task.productId)}</span>
            <span className="k">Team</span><span className="v">{task.team || "-"}</span>
            <span className="k">Owner</span><span className="v">{task.owner || "-"}{task.ownerUserId ? <span className="hint"> · linked</span> : <span className="hint"> · not linked</span>}</span>
            {task.reviewer ? <><span className="k">Reviewer</span><span className="v">{task.reviewer}{task.reviewerUserId ? <span className="hint"> · linked</span> : <span className="hint"> · not linked</span>}</span></> : null}
            <span className="k">Priority</span><span className="v"><PrBadge t={task} /> Level {priorityOf(task)}</span>
            <span className="k">Start</span><span className="v tnum">{fmtDate(task.startDate)}</span>
            <span className="k">Due</span><span className="v tnum" style={e.overdue ? { color: "color-mix(in srgb, var(--s-overdue) 80%, var(--fg))", fontWeight: 600 } : undefined}>{fmtDate(task.dueDate)}</span>
            {task.serviceRequest ? <><span className="k">Request</span><span className="v"><span className="sr">{task.serviceRequest}</span></span></> : null}
            {task.blocker ? <><span className="k">Blocker</span><span className="v"><BlockerNote text={task.blocker} /></span></> : null}
            <span className="k">Created by</span><span className="v">{task.createdBy || "-"} <span className="hint">{task.createdAt ? fmtTs(task.createdAt) : ""}</span></span>
          </div>
          {!asOf && <RequestUpdateBox task={task} onSent={onPosted} />}
          {canWrite && awaiting && (
            <div className="confirmbox-inline">
              <div style={{ fontWeight: 600, marginBottom: 2 }}>Owner marked this done</div>
              <div className="hint" style={{ marginBottom: 8 }}>{task.ownerDoneBy || "The owner"} is waiting for your confirmation.</div>
              {!sendBackOpen ? (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                  <button className="btn primary sm" onClick={confirmDone} disabled={busy}>Confirm complete</button>
                  <button className="btn ghost sm" onClick={() => setSendBackOpen(true)} disabled={busy}>Send back</button>
                </div>
              ) : (
                <div className="field" style={{ margin: 0 }}>
                  <label htmlFor="fld-comment-for-the-owner-re-1634">Comment for the owner (required)</label>
                  <textarea id="fld-comment-for-the-owner-re-1634" value={sendBackText} onChange={(e2) => setSendBackText(e2.target.value)} placeholder="what still needs doing" rows={2} />
                  <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 6 }}>
                    <button className="btn ghost sm" onClick={() => { setSendBackOpen(false); setSendBackText(""); }}>Cancel</button>
                    <button className="btn primary sm" onClick={doSendBack} disabled={busy}>Send back</button>
                  </div>
                </div>
              )}
            </div>
          )}
          {canWrite && !task.ownerUserId && members.length > 0 && (
            <div className="field">
              <label htmlFor="fld-link-owner-to-an-account-1646">Link owner to an account</label>
              <div style={{ display: "flex", gap: 8 }}>
                <select id="fld-link-owner-to-an-account-1646" value={assignTo} onChange={(e2) => setAssignTo(e2.target.value)} style={{ flex: 1 }}>
                  <option value="">Choose a member…</option>
                  {members.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
                <button className="btn sm" onClick={assignOwner} disabled={busy || !assignTo}>Link</button>
              </div>
              <div className="hint" style={{ marginTop: 4 }}>Owner typed as “{task.owner}”. Link it to the right account so they get this in My tasks.</div>
            </div>
          )}
          {canWrite && (
            <div className="addupd">
              <div className="field"><label htmlFor="fld-change-status">Change status</label><select id="fld-change-status" value={status} onChange={(e2) => setStatus(e2.target.value as StatusKey)}>{EDIT_STATUSES.map((s) => <option key={s} value={s}>{statusMeta(s).label}</option>)}</select>
                {status !== "NOT_STARTED" && (!task.startDate || !task.dueDate) ? <div className="hint" style={{ color: "var(--s-overdue)", marginTop: 4 }}>This task has no start or due date. Use “Edit details” to set them before moving it out of Not started.</div> : null}</div>
              <div className="field"><label htmlFor="fld-progress-note">Progress note</label><textarea id="fld-progress-note" value={note} onChange={(e2) => setNote(e2.target.value)} placeholder="what moved; add evidence the task is alive" /></div>
              <div className={status === "BLOCKED" ? "field req" : "field"}><label htmlFor="fld-blocker-2">Blocker{status === "BLOCKED" ? " (required)" : " (optional)"}</label><input id="fld-blocker-2" value={blocker} onChange={(e2) => setBlocker(e2.target.value)} placeholder={status === "BLOCKED" ? "why it is blocked and what it is waiting on" : "leave blank if not blocked"} />
                {status === "BLOCKED" && !blocker.trim() ? <div className="hint" style={{ color: "var(--s-overdue)", marginTop: 4 }}>A blocked task needs a reason. Add the blocker to post this.</div> : null}</div>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}><button className="btn sm" onClick={() => onEdit(task)}>Edit details</button><button className="btn primary sm" onClick={post} disabled={busy}>{busy ? "Posting…" : "Post update"}</button></div>
              {err && <div className="err" role="alert">{err}</div>}
            </div>
          )}
          {ownerActing && iAmOwner && (
            <div className="addupd">
              {awaiting ? <div className="hint" style={{ marginBottom: 8 }}>You marked this done. Awaiting Manager confirmation.</div> : null}
              <div className="field"><label htmlFor="fld-progress-note-2">Progress note</label><textarea id="fld-progress-note-2" value={ownerNote} onChange={(e2) => setOwnerNote(e2.target.value)} placeholder="what you did; evidence it is moving" rows={3} /></div>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                {iCreated ? <button className="btn sm" onClick={() => onEdit(task)} disabled={busy}>Edit details</button> : null}
                <button className="btn sm" onClick={ownerPostNote} disabled={busy}>Post note</button>
                {!awaiting && task.status !== "COMPLETE" ? <button className="btn primary sm" onClick={() => setConfirmMarkDone(true)} disabled={busy}>Mark done</button> : null}
              </div>
              {err && <div className="err" role="alert">{err}</div>}
            </div>
          )}
          {reviewerActing && iAmReviewer && (
            <div className="addupd">
              <div className="hint" style={{ marginBottom: 8 }}>You are the reviewer on this task. Add a review note; the manager and owner can see it in the history.</div>
              <div className="field"><label htmlFor="fld-review-note">Review note</label><textarea id="fld-review-note" value={reviewerNote} onChange={(e2) => setReviewerNote(e2.target.value)} placeholder="your review feedback" rows={3} /></div>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button className="btn primary sm" onClick={reviewerPostNote} disabled={busy}>Post review note</button>
              </div>
              {err && <div className="err" role="alert">{err}</div>}
            </div>
          )}
          <div className="hist" style={{ marginTop: 16 }}>
            <h3>Task history ({hist.length})</h3>
            {!hist.length && <div className="hint">No history yet.</div>}
            {hist.map((a) => (
              <div className="hline" key={a.id}>
                <span className="hd" style={{ ["--c" as string]: a.toStatus ? `var(${statusMeta(a.toStatus).colorVar})` : "var(--muted)" }} />
                <div style={{ minWidth: 0 }}><div>{histText(a)}</div><div className="ht">{a.author} · {fmtTs(a.ts)}</div></div>
              </div>
            ))}
          </div>
        </div>
      </div>
      {confirmExit && <ConfirmExit what={`your update on “${task.title}”`} saving={busy} onSave={saveAndExit} onDiscard={onClose} onCancel={() => setConfirmExit(false)} />}
      {confirmPost && <ConfirmAction title="Post this update?" message={<>Change the status of <b>{task.title}</b> from <b>{statusMeta(task.status).label}</b> to <b>{statusMeta(status).label}</b>?</>} confirmLabel="Post update" busy={busy} onConfirm={reallyPost} onCancel={() => { if (!busy) setConfirmPost(false); }} />}
      {confirmMarkDone && <ConfirmAction title="Mark as done?" message={<>Mark <b>{task.title}</b> as done and send it to the manager for confirmation?</>} confirmLabel="Mark done" busy={busy} onConfirm={() => { setConfirmMarkDone(false); ownerMarkDone(); }} onCancel={() => { if (!busy) setConfirmMarkDone(false); }} />}
    </>
  );
}

// Request Update (F-TASK-10): ask the task owner for an update by email. Shows
// the last request's state, and asks for the owner's email when the owner is a
// free-text name with no account. Renders nothing for people who cannot request
// and when there is no request history to show.
type RequestSummary = {
  canRequest: boolean; needsLink?: boolean; isAdmin?: boolean; ownerLinked: boolean; ownerName: string; ownerEmail: string | null; contactEmail: string | null; cooldownUntil: string | null;
  last: { createdAt: string; requestedByName: string; recipientName: string; recipientEmail: string; state: "open" | "responded" | "expired" | "superseded"; respondedAt: string | null; responseType: string | null } | null;
};
function daysAgo(iso: string) {
  const d = Math.floor((Date.now() - +new Date(iso)) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "1 day ago" : `${d} days ago`;
}
function RequestUpdateBox({ task, onSent }: { task: Task; onSent: (msg: string) => void }) {
  const [s, setS] = useState<RequestSummary | null>(null);
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    api(`/api/tasks/${task.id}/request-update`).then((d: RequestSummary) => { if (live) { setS(d); setEmail(d.contactEmail || ""); } }).catch(() => {});
    return () => { live = false; };
  }, [task.id, task.ownerUserId]);
  if (!s || (!s.canRequest && !s.needsLink && !s.last)) return null;

  const to = s.ownerLinked ? (s.ownerEmail || "") : email.trim().toLowerCase();
  function start() {
    setErr("");
    if (!s!.ownerLinked && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) { setErr("Enter the task owner's email."); return; }
    setConfirming(true);
  }
  async function send() {
    setBusy(true); setErr("");
    try {
      const d = await api(`/api/tasks/${task.id}/request-update`, { method: "POST", body: JSON.stringify({ email: s!.ownerLinked ? undefined : to, message: message.trim() || undefined }) });
      setS(d); setOpen(false); setMessage(""); setConfirming(false);
      onSent(`Update requested from ${d.ownerName || task.owner}`);
    } catch (ex) { setErr((ex as Error).message); setConfirming(false); }
    finally { setBusy(false); }
  }

  const l = s.last;
  const lastLine = l ? (
    l.state === "responded"
      ? `Last update request ${daysAgo(l.createdAt)} by ${l.requestedByName}: ${l.recipientName} replied ${l.respondedAt ? daysAgo(l.respondedAt) : ""}${l.responseType === "completed" ? " (completed)" : l.responseType === "blocked" ? " (blocked)" : ""}.`
      : l.state === "open"
        ? `Update requested ${daysAgo(l.createdAt)} by ${l.requestedByName}, no reply yet.`
        : `Update requested ${daysAgo(l.createdAt)} by ${l.requestedByName}, no reply (link ${l.state === "expired" ? "expired" : "replaced"}).`
  ) : null;

  return (
    <div className="confirmbox-inline">
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <div style={{ fontWeight: 600, flex: 1 }}>Request update</div>
        {s.canRequest && !open && !s.cooldownUntil ? <button className="btn sm" onClick={() => { setErr(""); setOpen(true); }}>Request update</button> : null}
      </div>
      {lastLine ? <div className="hint" style={{ marginTop: 4, color: l?.state === "open" ? "var(--s-overdue)" : undefined }}>{lastLine}</div> : <div className="hint" style={{ marginTop: 4 }}>Email {s.ownerName} asking whether this task is done, with buttons to confirm or share an update.</div>}
      {s.needsLink ? <div className="hint" style={{ marginTop: 4 }}>“{task.owner}” has no ProdBoard account yet. Link the owner to an account to request an update{s.isAdmin ? ", or turn on update requests to owners without an account in Org settings" : ""}.</div> : null}
      {s.canRequest && s.cooldownUntil && !open ? <div className="hint" style={{ marginTop: 4 }}>You can ask again after {fmtTs(s.cooldownUntil)}.</div> : null}
      {open && (
        <div style={{ marginTop: 8 }}>
          {s.ownerLinked ? (
            <div className="hint" style={{ marginBottom: 6 }}>Sends to {s.ownerName} ({s.ownerEmail}).</div>
          ) : (
            <div className="field" style={{ margin: "0 0 8px" }}>
              <label htmlFor="fld-enter-task-owner-s-email-1776">Enter task owner's email</label>
              <input id="fld-enter-task-owner-s-email-1776" type="email" value={email} onChange={(e2) => setEmail(e2.target.value)} placeholder="name@company.com" />
              <div className="hint" style={{ marginTop: 4 }}>“{task.owner}” has no ProdBoard account. The email is saved for next time and recorded in the task history. After replying they'll be offered an account.</div>
            </div>
          )}
          <div className="field" style={{ margin: "0 0 8px" }}>
            <label htmlFor="fld-message-optional-1782">Message (optional)</label>
            <textarea id="fld-message-optional-1782" value={message} onChange={(e2) => setMessage(e2.target.value)} rows={2} maxLength={1000} placeholder="anything specific you need to know" />
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button className="btn ghost sm" onClick={() => { setOpen(false); setErr(""); }} disabled={busy}>Cancel</button>
            <button className="btn primary sm" onClick={start} disabled={busy}>Send request</button>
          </div>
        </div>
      )}
      {err && <div className="err" role="alert">{err}</div>}
      {confirming && <ConfirmAction title="Send update request?" message={<>Email <b>{to}</b> asking for an update on <b>{task.title}</b>?</>} confirmLabel={busy ? "Sending…" : "Send"} busy={busy} onConfirm={send} onCancel={() => { if (!busy) setConfirming(false); }} />}
    </div>
  );
}

// A generic confirm dialog (used for status moves and marking a task done).
function ConfirmAction({ title, message, confirmLabel, busy, onConfirm, onCancel }: { title: string; message: React.ReactNode; confirmLabel: string; busy: boolean; onConfirm: () => void; onCancel: () => void; }) {
  return (
    <div className="confirmwrap" onClick={onCancel}>
      <div className="confirmbox" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3>{title}</h3>
        <p>{message}</p>
        <div className="confirm-actions">
          <button className="btn ghost sm" onClick={onCancel} disabled={busy} data-dialog-close>Cancel</button>
          <button className="btn primary sm" onClick={onConfirm} disabled={busy}>{busy ? "Working…" : confirmLabel}</button>
        </div>
      </div>
    </div>
  );
}

// A guard shown when the user clicks away with unsaved input.
function ConfirmExit({ what, saving, onSave, onDiscard, onCancel }: { what: string; saving: boolean; onSave: () => void; onDiscard: () => void; onCancel: () => void; }) {
  return (
    <div className="confirmwrap" onClick={onCancel}>
      <div className="confirmbox" role="alertdialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3>Unsaved changes</h3>
        <p>You have unsaved changes to {what}. Do you want to save before leaving?</p>
        <div className="confirm-actions">
          <button className="btn ghost sm" onClick={onDiscard}>Discard</button>
          <button className="btn sm" onClick={onCancel} data-dialog-close>Keep editing</button>
          <button className="btn primary sm" onClick={onSave} disabled={saving}>{saving ? "Saving…" : "Save update"}</button>
        </div>
      </div>
    </div>
  );
}

// ---------------- Product create / settings ----------------
function ProductCreateModal({ people, onClose, onCreate }: { people: string[]; onClose: () => void; onCreate: (body: { name: string; pm: string; type: string }) => void; }) {
  const [name, setName] = useState(""); const [pm, setPm] = useState(""); const [type, setType] = useState(""); const [err, setErr] = useState("");
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>New product</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <div className="field"><label htmlFor="fld-product-name-name-only">Product name (name only)</label><input id="fld-product-name-name-only" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. CashToken, Winbundle, Fela" /></div>
          <div className="field"><span className="flabel" id="fld-ptype-label">Type (pick one, set at creation)</span>
            <div className="typegrid" role="radiogroup" aria-labelledby="fld-ptype-label">{PTYPES.map((ty) => <label className="tychk" key={ty}><input type="radio" name="ptype" checked={type === ty} onChange={() => setType(ty)} /> {ty}</label>)}</div>
            <div className="hint" style={{ marginTop: 4 }}>Type is fixed after creation. Shows as name + type, e.g. “Winbundle Mobile App”.</div>
          </div>
          <div className="field"><label htmlFor="fld-manager">Manager</label><input id="fld-manager" list="people-dl" value={pm} onChange={(e) => setPm(e.target.value)} placeholder="Manager name" /><datalist id="people-dl">{people.map((p) => <option key={p} value={p} />)}</datalist></div>
          {err && <div className="err" role="alert">{err}</div>}
        </div>
        <div className="dfoot"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => { if (!name.trim()) { setErr("Name the product."); return; } onCreate({ name, pm, type }); }}>Create product</button></div>
      </div>
    </>
  );
}

function ProductSettingsModal({ product, people, isAdmin, onClose, onSave, onDecom }: { product: Product; people: string[]; isAdmin: boolean; onClose: () => void; onSave: (body: { name: string; pm: string }) => void; onDecom: () => void; }) {
  const [name, setName] = useState(product.name); const [pm, setPm] = useState(product.pm || ""); const [err, setErr] = useState("");
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>Product settings</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <div className="field"><label htmlFor="fld-product-name">Product name</label><input id="fld-product-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div className="field"><span className="flabel">Type (fixed)</span><div style={{ paddingTop: 2 }}><span className="ptag" style={{ margin: 0 }}>{product.type || "-"}</span> <span className="hint">type can’t be changed after creation</span></div></div>
          <div className="field"><label htmlFor="fld-manager-2">Manager</label><input id="fld-manager-2" list="people-dl2" value={pm} onChange={(e) => setPm(e.target.value)} placeholder="Manager name" /><datalist id="people-dl2">{people.map((p) => <option key={p} value={p} />)}</datalist></div>
          {err && <div className="err" role="alert">{err}</div>}
        </div>
        <div className="dfoot">
          <button className="btn ghost" onClick={onDecom}>{product.decommissioned ? "Recommission" : "Decommission"}</button>
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={() => { if (!name.trim()) { setErr("Name can’t be empty."); return; } onSave({ name, pm }); }}>Save</button>
        </div>
      </div>
    </>
  );
}

// ---------------- Profile (edit own name, OTP-verified) ----------------
function ProfileModal({ currentName, onClose, onSaved, flash }: { currentName: string; onClose: () => void; onSaved: (m: string) => void; flash: (m: string) => void; }) {
  const [step, setStep] = useState<"name" | "code">("name");
  const [name, setName] = useState(currentName);
  const [code, setCode] = useState("");
  const [relayed, setRelayed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  async function start() {
    const n = name.trim();
    if (!n) { setErr("Enter a name."); return; }
    if (n === currentName) { setErr("That is already your name."); return; }
    setErr(""); setBusy(true);
    try {
      const d = await api("/api/me/name/start", { method: "POST", body: JSON.stringify({ name: n }) });
      setRelayed(!!d.relayed); setStep("code"); setBusy(false);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  async function signOutEverywhere() {
    setErr(""); setBusy(true);
    try {
      await api("/api/auth/logout-all", { method: "POST" });
      window.location.href = "/login";
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  async function verify() {
    if (!/^\d{4}$/.test(code)) { setErr("Enter the 4-digit code."); return; }
    setErr(""); setBusy(true);
    try {
      await api("/api/me/name/verify", { method: "POST", body: JSON.stringify({ code }) });
      onSaved("Name updated");
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  }
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>Your profile</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          {step === "name" ? (
            <>
              <div className="field"><label htmlFor="pf-name">Display name</label><input id="pf-name" value={name} onChange={(e) => setName(e.target.value)} /></div>
              <div className="hint">Changing your name needs email verification and must be unique in your organization. It is how products are matched to you, so set it to the exact Manager name on your products (for example “Majesty”).</div>
              {err && <div className="err" role="alert">{err}</div>}
              <div className="field" style={{ marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--border)" }}>
                <span className="flabel">Sessions</span>
                <div className="hint" style={{ marginBottom: 8 }}>Signed in on a shared or lost device? This signs you out everywhere, including here.</div>
                <button className="btn sm" onClick={signOutEverywhere} disabled={busy}>Sign out of all devices</button>
              </div>
            </>
          ) : (
            <>
              <p className="lead">{relayed ? "A 4-digit code was sent to your workspace administrator. Ask them for it." : "Enter the 4-digit code we emailed you."}</p>
              <div className="field"><label htmlFor="pf-code">Verification code</label>
                <input id="pf-code" inputMode="numeric" maxLength={4} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 4))} style={{ fontSize: 22, letterSpacing: 8, textAlign: "center" }} placeholder="0000" autoFocus /></div>
              {err && <div className="err" role="alert">{err}</div>}
            </>
          )}
        </div>
        <div className="dfoot">
          <button className="btn" onClick={onClose}>Cancel</button>
          {step === "name"
            ? <button className="btn primary" onClick={start} disabled={busy}>{busy ? "Sending…" : "Send code"}</button>
            : <button className="btn primary" onClick={verify} disabled={busy}>{busy ? "Verifying…" : "Verify & save"}</button>}
        </div>
      </div>
    </>
  );
}

// ---------------- Import products ----------------
function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else inQ = false; }
      else cell += c;
    } else if (c === '"') inQ = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}
function rowsToProducts(matrix: string[][]): { name: string; type: string; pm: string }[] {
  if (!matrix.length) return [];
  const header = matrix[0].map((h) => h.trim().toLowerCase());
  const looksHeader = header.some((h) => /(name|product|type|manager|pm)/.test(h));
  let nameI = 0, typeI = 1, pmI = 2;
  let start = 0;
  if (looksHeader) {
    start = 1;
    const find = (preds: ((h: string) => boolean)[]) => { for (const p of preds) { const i = header.findIndex(p); if (i >= 0) return i; } return -1; };
    nameI = find([(h) => h === "name" || h === "product", (h) => h.includes("product") && !h.includes("type") && !h.includes("manager"), (h) => h.includes("name")]);
    typeI = find([(h) => h.includes("type")]);
    pmI = find([(h) => h.includes("manager") || h === "pm", (h) => h.includes("pm")]);
  }
  const out: { name: string; type: string; pm: string }[] = [];
  for (let r = start; r < matrix.length; r++) {
    const row = matrix[r];
    const name = (nameI >= 0 ? row[nameI] : row[0] || "").trim();
    if (!name || /^\d+$/.test(name)) { /* skip blank or pure-number index cells */ }
    const type = (typeI >= 0 ? row[typeI] || "" : "").trim();
    const pm = (pmI >= 0 ? row[pmI] || "" : "").trim();
    if (name) out.push({ name, type, pm });
  }
  return out;
}
function ImportModal({ onClose, onDone, flash }: { onClose: () => void; onDone: (msg: string) => void; flash: (m: string) => void; }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => rowsToProducts(parseCSV(text)), [text]);
  async function readFile(f: File) {
    const name = f.name.toLowerCase();
    if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
      flash("Save the sheet as CSV and upload that, or paste the rows.");
      return;
    }
    setText(await f.text());
  }
  async function doImport() {
    if (!rows.length) { flash("No rows found. Paste CSV or choose a .csv file."); return; }
    setBusy(true);
    try {
      const res = await api("/api/products/import", { method: "POST", body: JSON.stringify({ rows }) });
      onDone(`Imported ${res.created}, skipped ${res.skipped} (already present).`);
    } catch (e) { flash((e as Error).message); setBusy(false); }
  }
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>Import products</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <p className="lead" style={{ marginBottom: 12 }}>Upload a CSV or paste rows with columns <b>Name, Type, PM</b> (a header row is detected automatically). Types are matched to the standard set; unknown types become “Other”. Products whose name already exists are skipped.</p>
          <div className="field">
            <label htmlFor="imp-file">CSV file</label>
            <input id="imp-file" type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); }} />
          </div>
          <div className="field">
            <label htmlFor="imp-text">…or paste rows</label>
            <textarea id="imp-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={"Name,Type,PM\nWinBundle Website,Website,Chisom"} style={{ minHeight: 120, fontFamily: "var(--mono)" }} />
          </div>
          <div className="hint">{rows.length ? `${rows.length} product${rows.length === 1 ? "" : "s"} detected.` : "No rows detected yet."}</div>
        </div>
        <div className="dfoot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={doImport} disabled={busy || !rows.length}>{busy ? "Importing…" : `Import ${rows.length || ""}`.trim()}</button>
        </div>
      </div>
    </>
  );
}

// ---------------- Import tasks ----------------
type ImportTaskRow = { ref: string; product: string; type: string; title: string; team: string; owner: string; reviewer: string; priority: string; status: string; startDate: string; dueDate: string; context: string; blocker: string; note1: string; note2: string };
const TASK_COLS: (keyof ImportTaskRow)[] = ["ref", "product", "type", "title", "team", "owner", "reviewer", "priority", "status", "startDate", "dueDate", "context", "blocker", "note1", "note2"];
function rowsToTasks(matrix: string[][]): ImportTaskRow[] {
  if (!matrix.length) return [];
  const header = matrix[0].map((h) => h.trim().toLowerCase());
  const looksHeader = header.some((h) => /(ref|task|product|title|owner|status|type|due|note)/.test(h));
  const col: Record<keyof ImportTaskRow, number> = { ref: 0, product: 1, type: 2, title: 3, team: 4, owner: 5, reviewer: 6, priority: 7, status: 8, startDate: 9, dueDate: 10, context: 11, blocker: 12, note1: 13, note2: 14 };
  let start = 0;
  if (looksHeader) {
    start = 1;
    const find = (preds: ((h: string) => boolean)[]) => { for (const p of preds) { const i = header.findIndex(p); if (i >= 0) return i; } return -1; };
    col.ref = find([(h) => h === "ref" || h === "task id" || h === "id", (h) => h.includes("ref")]);
    col.product = find([(h) => h === "product", (h) => h.includes("product") && !h.includes("type")]);
    col.type = find([(h) => h === "type" || h.includes("type")]);
    col.title = find([(h) => h === "title", (h) => h === "task", (h) => h.includes("title"), (h) => h.includes("task") && !h.includes("id")]);
    col.team = find([(h) => h === "team", (h) => h.includes("team"), (h) => h.includes("discipline")]);
    col.owner = find([(h) => h === "owner", (h) => h.includes("owner")]);
    col.reviewer = find([(h) => h.includes("review")]);
    col.priority = find([(h) => h.includes("priorit")]);
    col.status = find([(h) => h === "status", (h) => h.includes("status")]);
    col.startDate = find([(h) => h.includes("start")]);
    col.dueDate = find([(h) => h.includes("due")]);
    col.context = find([(h) => h.includes("context"), (h) => h.includes("description")]);
    col.blocker = find([(h) => h.includes("blocker"), (h) => h.includes("dependency")]);
    col.note1 = find([(h) => h.includes("note 1") || h.includes("note1"), (h) => h.includes("note") && h.includes("1")]);
    col.note2 = find([(h) => h.includes("note 2") || h.includes("note2"), (h) => h.includes("note") && h.includes("2")]);
  }
  const cell = (row: string[], i: number) => (i >= 0 ? (row[i] || "") : "").trim();
  const out: ImportTaskRow[] = [];
  for (let r = start; r < matrix.length; r++) {
    const row = matrix[r];
    const rec = {} as ImportTaskRow;
    TASK_COLS.forEach((c) => { rec[c] = cell(row, col[c]); });
    if (rec.title && rec.product) out.push(rec);
  }
  return out;
}
function TaskImportModal({ onClose, onDone, flash }: { onClose: () => void; onDone: (msg: string) => void; flash: (m: string) => void; }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const rows = useMemo(() => rowsToTasks(parseCSV(text)), [text]);
  async function readFile(f: File) {
    const name = f.name.toLowerCase();
    if (name.endsWith(".xlsx") || name.endsWith(".xls")) { flash("Save the sheet as CSV and upload that, or paste the rows."); return; }
    setText(await f.text());
  }
  async function doImport() {
    if (!rows.length) { flash("No rows found. Paste CSV or choose a .csv file."); return; }
    setBusy(true);
    try {
      const res = await api("/api/tasks/import", { method: "POST", body: JSON.stringify({ rows }) });
      let msg = `Imported ${res.created} task${res.created === 1 ? "" : "s"}`;
      if (res.notes) msg += `, ${res.notes} progress note${res.notes === 1 ? "" : "s"}`;
      if (res.skipped) msg += `, skipped ${res.skipped}`;
      msg += ".";
      if (res.problems && res.problems.length) flash(res.problems[0]);
      onDone(msg);
    } catch (e) { flash((e as Error).message); setBusy(false); }
  }
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>Import tasks</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <p className="lead" style={{ marginBottom: 12 }}>Upload a CSV with columns <b>Ref, Product, Type, Title, Team, Owner, Reviewer, Priority, Status, Start Date, Due Date, Context, Blocker, Note 1, Note 2</b> (a header row is detected automatically). Products are matched or created by name and type; owners already on ProdBoard are linked to their accounts, the rest stay as labels to link later. Note 1 and Note 2 become progress notes. Rows whose Ref already exists are skipped, so re-running is safe.</p>
          <div className="field">
            <label htmlFor="tk-file">CSV file</label>
            <input id="tk-file" type="file" accept=".csv,text/csv" onChange={(e) => { const f = e.target.files?.[0]; if (f) readFile(f); }} />
          </div>
          <div className="field">
            <label htmlFor="tk-text">…or paste rows</label>
            <textarea id="tk-text" value={text} onChange={(e) => setText(e.target.value)} placeholder={"Ref,Product,Type,Title,Team,Owner,...,Status,Start Date,Due Date\nPRD-001-T01,WinBundle,Website,Written Content,Marketing,Jude,,2,NOT_STARTED,2026-10-01,2026-10-16"} style={{ minHeight: 120, fontFamily: "var(--mono)" }} />
          </div>
          <div className="hint">{rows.length ? `${rows.length} task${rows.length === 1 ? "" : "s"} detected.` : "No rows detected yet."}</div>
        </div>
        <div className="dfoot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={doImport} disabled={busy || !rows.length}>{busy ? "Importing…" : `Import ${rows.length || ""}`.trim()}</button>
        </div>
      </div>
    </>
  );
}

// ---------------- Notification settings ----------------
function NotificationsModal({ onClose, flash }: { onClose: () => void; flash: (m: string) => void; }) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [digest, setDigest] = useState(false);
  const [muted, setMuted] = useState<Set<string>>(new Set());
  const [events, setEvents] = useState<{ key: string; label: string }[]>([]);
  const [configured, setConfigured] = useState(true);

  useEffect(() => {
    (async () => {
      try {
        const d = await api("/api/me/notifications");
        setDigest(!!d.emailDigest);
        setMuted(new Set<string>(d.emailMuted || []));
        setEvents(d.events || []);
        setConfigured(d.emailConfigured !== false);
      } catch (e) { flash((e as Error).message); }
      setLoading(false);
    })();
  }, [flash]);

  function toggleEvent(key: string) {
    setMuted((s) => { const n = new Set(s); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  }

  async function save() {
    setBusy(true);
    try {
      await api("/api/me/notifications", { method: "POST", body: JSON.stringify({ emailDigest: digest, emailMuted: Array.from(muted) }) });
      flash("Notification settings saved");
      onClose();
    } catch (e) { flash((e as Error).message); setBusy(false); }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>Email notifications</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          {loading ? <div className="hint">Loading…</div> : (
            <>
              <label className="rolechk" style={{ alignItems: "flex-start" }}>
                <input type="checkbox" checked={digest} onChange={(e) => setDigest(e.target.checked)} />
                <span>
                  <b>Notify me by email</b>
                  <div className="hint" style={{ marginTop: 2 }}>Updates are batched and sent at most once every 15 minutes, so related events arrive in a single email rather than one per event. In-app notifications are unaffected.</div>
                </span>
              </label>
              {!configured && <div className="banner-ok" style={{ marginTop: 10 }}>Email sending is not set up on the server yet, so these will take effect once it is. Your choices are still saved.</div>}
              <fieldset className="plainset" disabled={!digest} style={{ marginTop: 14, opacity: digest ? 1 : 0.5 }}>
                <legend className="hint" style={{ marginBottom: 6 }}>Email me about:</legend>
                {events.map((ev) => (
                  <label key={ev.key} className="rolechk">
                    <input type="checkbox" checked={!muted.has(ev.key)} onChange={() => toggleEvent(ev.key)} />
                    <span>{ev.label}</span>
                  </label>
                ))}
              </fieldset>
            </>
          )}
        </div>
        <div className="dfoot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={busy || loading}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </div>
    </>
  );
}

// ---------------- Invite ----------------
// ---------------- Product groups ----------------
function GroupsModal({ groups, products, tasks, onClose, onChanged, onActivate, flash }: { groups: Group[]; products: Product[]; tasks: Task[]; onClose: () => void; onChanged: () => Promise<void> | void; onActivate: (id: string) => void; flash: (m: string) => void; }) {
  const [mode, setMode] = useState<"list" | "edit">(groups.length ? "list" : "edit");
  const [editing, setEditing] = useState<Group | null>(null);
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set()); // products
  const [pickedOwners, setPickedOwners] = useState<Set<string>>(new Set());
  const [pickedTasks, setPickedTasks] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<"owners" | "products" | "tasks">("owners");
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [nameErr, setNameErr] = useState("");
  const [pickErr, setPickErr] = useState("");
  const [glow, setGlow] = useState(false);
  const flagName = () => { setNameErr("Give the group a name."); setGlow(false); requestAnimationFrame(() => setGlow(true)); };

  const prodById = useMemo(() => { const m: Record<string, Product> = {}; products.forEach((p) => (m[p.id] = p)); return m; }, [products]);
  const active = useMemo(() => products.filter((p) => !p.decommissioned), [products]);
  const owners = useMemo(() => Array.from(new Set(tasks.map((t) => (t.owner || "").trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b)), [tasks]);

  const prodList = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = [...active].sort((a, b) => a.name.localeCompare(b.name));
    return q ? base.filter((p) => productOption(p).toLowerCase().includes(q)) : base;
  }, [active, query]);
  const ownerList = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? owners.filter((o) => o.toLowerCase().includes(q)) : owners;
  }, [owners, query]);
  const taskList = useMemo(() => {
    const q = query.trim().toLowerCase();
    const base = [...tasks].sort((a, b) => a.title.localeCompare(b.title));
    return q ? base.filter((t) => `${t.title} ${t.owner || ""} ${prodById[t.productId || ""]?.name || ""}`.toLowerCase().includes(q)) : base;
  }, [tasks, query, prodById]);

  const totalPicked = picked.size + pickedOwners.size + pickedTasks.size;
  const toggleIn = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => { const n = new Set(set); if (n.has(id)) n.delete(id); else n.add(id); setter(n); if (pickErr) setPickErr(""); };

  function startNew() { setEditing(null); setName(""); setPicked(new Set()); setPickedOwners(new Set()); setPickedTasks(new Set()); setQuery(""); setTab("owners"); setMode("edit"); }
  function startEdit(g: Group) { setEditing(g); setName(g.name); setPicked(new Set(g.productIds || [])); setPickedOwners(new Set(g.ownerNames || [])); setPickedTasks(new Set(g.taskIds || [])); setQuery(""); setTab((g.ownerNames || []).length ? "owners" : (g.productIds || []).length ? "products" : "tasks"); setMode("edit"); }

  async function save() {
    const nm = name.trim();
    if (!nm) { flagName(); return; }
    if (totalPicked === 0) { setPickErr("Pick at least one owner, product, or task."); return; }
    setNameErr(""); setPickErr("");
    const body = { name: nm, productIds: Array.from(picked), ownerNames: Array.from(pickedOwners), taskIds: Array.from(pickedTasks) };
    setBusy(true);
    try {
      if (editing) {
        await api(`/api/groups/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) });
        flash("Group updated");
      } else {
        const d = await api("/api/groups", { method: "POST", body: JSON.stringify(body) });
        if (d.group?.id) onActivate(d.group.id);
        flash("Group created");
      }
      await onChanged();
      setMode("list");
    } catch (e) { flash((e as Error).message); } finally { setBusy(false); }
  }
  async function remove(g: Group) {
    if (!confirm(`Delete the group “${g.name}”? This does not change any products or tasks.`)) return;
    setBusy(true);
    try { await api(`/api/groups/${g.id}`, { method: "DELETE" }); await onChanged(); flash("Group deleted"); } catch (e) { flash((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{mode === "edit" ? (editing ? "Edit group" : "New group") : "Product groups"}</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          {mode === "list" ? (
            <>
              <p className="lead" style={{ marginBottom: 12 }}>Your groups are personal. A group can gather tasks by owner, by product, or by individually picked task, in any mix. Owner-based picks are dynamic: new tasks for those owners join the group automatically.</p>
              {groups.length === 0 ? <div className="hint" style={{ marginBottom: 12 }}>You have no groups yet.</div> : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
                  {groups.map((g) => (
                    <div className="prow" key={g.id}>
                      <div className="prow-top">
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }}>{g.name}</div>
                          <div className="hint">{[g.ownerNames?.length ? `${g.ownerNames.length} owner${g.ownerNames.length === 1 ? "" : "s"}` : "", g.productIds?.length ? `${g.productIds.length} product${g.productIds.length === 1 ? "" : "s"}` : "", g.taskIds?.length ? `${g.taskIds.length} pinned task${g.taskIds.length === 1 ? "" : "s"}` : ""].filter(Boolean).join(" · ") || "empty"}</div>
                        </div>
                        <button className="btn ghost sm" onClick={() => startEdit(g)}>Edit</button>
                        <button className="btn ghost sm" onClick={() => remove(g)} disabled={busy}>Delete</button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <button className="btn primary sm" onClick={startNew}>+ New group</button>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="gname">Group name</label>
                {nameErr && <div className="err" role="alert" style={{ marginBottom: 6 }}>{nameErr}</div>}
                <input id="gname" className={glow ? "glowred" : ""} onAnimationEnd={() => setGlow(false)} value={name} onChange={(e) => { setName(e.target.value); if (nameErr) setNameErr(""); }} placeholder="e.g. Tuesday Standup" autoFocus />
              </div>
              <div className="field">
                {pickErr && <div className="err" role="alert" style={{ marginBottom: 6 }}>{pickErr}</div>}
                <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 6 }}>
                  <div className="segmented sm">
                    <button type="button" aria-pressed={tab === "owners"} onClick={() => { setTab("owners"); setQuery(""); }}>Owners{pickedOwners.size ? ` (${pickedOwners.size})` : ""}</button>
                    <button type="button" aria-pressed={tab === "products"} onClick={() => { setTab("products"); setQuery(""); }}>Products{picked.size ? ` (${picked.size})` : ""}</button>
                    <button type="button" aria-pressed={tab === "tasks"} onClick={() => { setTab("tasks"); setQuery(""); }}>Tasks{pickedTasks.size ? ` (${pickedTasks.size})` : ""}</button>
                  </div>
                  <span className="grow" />
                  <span className="hint">{totalPicked} selected</span>
                </div>
                <div className="hint" style={{ marginBottom: 6 }}>
                  {tab === "owners" ? "Every task owned by the people you pick joins the group, including ones added later." : tab === "products" ? "All tasks under the products you pick." : "Specific tasks you pin individually."}
                </div>
                <input type="search" placeholder={tab === "owners" ? "Filter owners…" : tab === "products" ? "Filter products…" : "Filter tasks…"} value={query} onChange={(e) => setQuery(e.target.value)} style={{ marginBottom: 8 }} />
                <div style={{ maxHeight: 300, overflowY: "auto", border: "1px solid var(--border)", borderRadius: "var(--radius-sm)" }}>
                  {tab === "owners" ? (
                    ownerList.length === 0 ? <div className="hint" style={{ padding: 10 }}>No owners match.</div>
                      : ownerList.map((o) => {
                        const on = pickedOwners.has(o);
                        return (
                          <label key={o} className={`gpickrow${on ? " on" : ""}`}>
                            <input type="checkbox" checked={on} onChange={() => toggleIn(pickedOwners, setPickedOwners, o)} />
                            <span style={{ flex: 1, minWidth: 0 }}><span className="gpick-name">{o}</span></span>
                          </label>
                        );
                      })
                  ) : tab === "products" ? (
                    prodList.length === 0 ? <div className="hint" style={{ padding: 10 }}>No products match.</div>
                      : prodList.map((p) => {
                        const on = picked.has(p.id);
                        return (
                          <label key={p.id} className={`gpickrow${on ? " on" : ""}`}>
                            <input type="checkbox" checked={on} onChange={() => toggleIn(picked, setPicked, p.id)} />
                            <span style={{ flex: 1, minWidth: 0 }}><span className="gpick-name">{p.name}</span><span className="hint" style={{ display: "block" }}>Manager: {p.pm || "unassigned"}{p.type ? ` · ${p.type}` : ""}</span></span>
                          </label>
                        );
                      })
                  ) : (
                    taskList.length === 0 ? <div className="hint" style={{ padding: 10 }}>No tasks match.</div>
                      : taskList.map((t) => {
                        const on = pickedTasks.has(t.id);
                        return (
                          <label key={t.id} className={`gpickrow${on ? " on" : ""}`}>
                            <input type="checkbox" checked={on} onChange={() => toggleIn(pickedTasks, setPickedTasks, t.id)} />
                            <span style={{ flex: 1, minWidth: 0 }}><span className="gpick-name">{t.title}</span><span className="hint" style={{ display: "block" }}>{t.owner || "unassigned"}{t.productId && prodById[t.productId] ? ` · ${prodById[t.productId].name}` : ""}</span></span>
                          </label>
                        );
                      })
                  )}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button className="btn ghost sm" onClick={() => (groups.length ? setMode("list") : onClose())} disabled={busy}>Cancel</button>
                <button className="btn primary sm" onClick={save} disabled={busy}>{busy ? "Saving…" : editing ? "Save changes" : "Create group"}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------- Highlights & presence ----------------
function HighlightDot({ color, name, onClick }: { color?: string; name?: string; onClick: (e: React.MouseEvent) => void }) {
  return (
    <button type="button" className={`hldot${color ? " on" : ""}`} aria-label={color ? `Highlighted${name ? `: ${name}` : ""}. Change highlight` : "Highlight task"} title={color && name ? `Highlight: ${name}` : "Highlight"}
      onClick={(e) => { e.stopPropagation(); onClick(e); }}
      style={color ? { ["--hl" as string]: color } : undefined}>
      {!color && <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M4 20h16" /><path d="M14 4l6 6-9 9H5v-6z" /></svg>}
    </button>
  );
}
function HighlightMenu({ taskId, x, y, presets, current, onPick, onEditPresets, onClose }: { taskId: string; x: number; y: number; presets: HlPreset[]; current?: string; onPick: (color: string | null) => void; onEditPresets: () => void; onClose: () => void; }) {
  void taskId;
  const [custom, setCustom] = useState(current && !presets.some((p) => p.color.toLowerCase() === current.toLowerCase()) && /^#[0-9a-fA-F]{6}$/.test(current) ? current : "#8B5CF6");
  const left = Math.min(x, (typeof window !== "undefined" ? window.innerWidth : 1200) - 244);
  const top = Math.min(y, (typeof window !== "undefined" ? window.innerHeight : 800) - 240);
  return (
    <>
      <div className="hlscrim" onClick={onClose} />
      <div className="hlmenu" style={{ left, top }} role="dialog" aria-label="Highlight">
        <div className="hlmenu-title">Highlight</div>
        {presets.map((p, i) => (
          <button key={i} type="button" className={`hlopt${current && current.toLowerCase() === p.color.toLowerCase() ? " on" : ""}`} onClick={() => onPick(p.color)}>
            <span className="hlsw" style={{ background: p.color }} />{p.name}
          </button>
        ))}
        <div className="hlcustom">
          <input type="color" value={/^#[0-9a-fA-F]{6}$/.test(custom) ? custom : "#8B5CF6"} onChange={(e) => setCustom(e.target.value)} aria-label="Custom highlight color" />
          <button type="button" className="btn sm" onClick={() => onPick(custom)}>Apply color</button>
        </div>
        {current ? <button type="button" className="hlopt remove" onClick={() => onPick(null)}>Remove highlight</button> : null}
        <button type="button" className="hllink" onClick={onEditPresets}>Edit presets</button>
      </div>
    </>
  );
}
function HighlightPresetsModal({ presets, onClose, onSaved, flash }: { presets: HlPreset[]; onClose: () => void; onSaved: (p: HlPreset[]) => void; flash: (m: string) => void; }) {
  const [p, setP] = useState<HlPreset[]>(presets.map((x) => ({ ...x })));
  const [busy, setBusy] = useState(false);
  function set(i: number, k: keyof HlPreset, v: string) { setP((prev) => prev.map((x, j) => (j === i ? { ...x, [k]: v } : x))); }
  async function save() {
    if (p.some((x) => !x.name.trim())) { flash("Give each preset a name."); return; }
    setBusy(true);
    try { const d = await api("/api/me/highlight-presets", { method: "PATCH", body: JSON.stringify({ presets: p.map((x) => ({ name: x.name.trim(), color: x.color })) }) }); onSaved(d.presets); }
    catch (e) { flash((e as Error).message); setBusy(false); }
  }
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>Highlight presets</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="dbody">
          <p className="lead" style={{ marginBottom: 12 }}>Two quick-pick colors for highlighting tasks. Highlights are private to you and stay with you across the board, list and sheet.</p>
          {p.map((x, i) => (
            <div key={i} className="two" style={{ alignItems: "flex-end" }}>
              <div className="field"><label htmlFor="fld-preset-name">Preset {i + 1} name</label><input id="fld-preset-name" value={x.name} onChange={(e) => set(i, "name", e.target.value)} maxLength={40} placeholder={i === 0 ? "e.g. Focus" : "e.g. Risk"} /></div>
              <div className="field"><label htmlFor="fld-color">Color</label><input id="fld-color" type="color" value={/^#[0-9a-fA-F]{6}$/.test(x.color) ? x.color : "#FDE047"} onChange={(e) => set(i, "color", e.target.value)} style={{ width: "100%", height: 40, padding: 2 }} /></div>
            </div>
          ))}
        </div>
        <div className="dfoot"><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save presets"}</button></div>
      </div>
    </>
  );
}
function PresencePanel({ members, meId, onClose }: { members: PresenceMember[]; meId: string; onClose: () => void; }) {
  const online = members.filter((m) => m.online);
  const offline = members.filter((m) => !m.online);
  return (
    <>
      <div className="hlscrim" onClick={onClose} />
      <div className="presencepanel" role="dialog" aria-label="Who is online">
        <div className="pp-head"><b>{online.length} online</b><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="pp-body">
          {online.map((m) => <div key={m.id} className="pp-row"><span className="live-dot" /><span className="pp-name">{m.name}{m.id === meId ? " (you)" : ""}</span><span className="pp-role">{roleLabel(m.role)}</span></div>)}
          {online.length === 0 ? <div className="hint" style={{ padding: "4px 2px" }}>No one is online right now.</div> : null}
          {offline.length ? <div className="pp-sep">Offline</div> : null}
          {offline.map((m) => <div key={m.id} className="pp-row off"><span className="idle-dot" /><span className="pp-name">{m.name}{m.id === meId ? " (you)" : ""}</span><span className="pp-last">{m.lastSeenAt ? relTime(m.lastSeenAt) : "never"}</span></div>)}
        </div>
      </div>
    </>
  );
}

function NotificationPanel({ items, unread, onOpenItem, onMarkAll, onSettings, onClose }: { items: { id: string; type: string; taskId: string | null; text: string; read: boolean; createdAt: string }[]; unread: number; onOpenItem: (n: { id: string; taskId: string | null; read: boolean }) => void; onMarkAll: () => void; onSettings: () => void; onClose: () => void; }) {
  return (
    <>
      <div className="hlscrim" onClick={onClose} />
      <div className="presencepanel" role="dialog" aria-label="Notifications">
        <div className="pp-head"><b>Notifications</b><div style={{ display: "flex", alignItems: "center", gap: 8 }}>{unread > 0 ? <button className="linklike" onClick={onMarkAll}>Mark all read</button> : null}<button className="linklike" onClick={onSettings} title="Email notification settings">Settings</button><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div></div>
        <div className="pp-body">
          {!items.length ? <div className="hint" style={{ padding: "6px 2px" }}>No notifications yet.</div> : items.map((n) => (
            <button key={n.id} className={`notif${n.read ? "" : " unread"}`} onClick={() => onOpenItem(n)}>
              <div className="notif-text">{n.text}</div>
              <div className="notif-time">{relTime(n.createdAt)}</div>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

// ---------------- To confirm (PM) ----------------
function FeedbacksView({ tasks, activity, dispName, onOpenTask }: { tasks: Task[]; activity: Activity[]; dispName: (id: string | null) => string; onOpenTask: (id: string) => void; }) {
  const list = [...tasks].sort((a, b) => (b.ownerDoneAt || "").localeCompare(a.ownerDoneAt || ""));
  return (
    <div className="pdlist" style={{ marginTop: 4 }}>
      {!list.length ? <div className="empty"><h3>Nothing awaiting confirmation</h3><p>When a task owner marks their work done, it appears here for you to confirm or send back.</p></div> : list.map((t) => {
        const lu = lastUpdateFor(t.id, activity);
        return (
          <button key={t.id} className="pdtask" style={{ ["--sc" as string]: "var(--warn-fg)" }} onClick={() => onOpenTask(t.id)}>
            <div className="pdtask-top"><span className="title">{t.title}</span><span className="awaitpill">Awaiting confirmation</span></div>
            <div className="meta"><span className="who">{t.ownerDoneBy || t.owner || "-"}</span><span>{dispName(t.productId)}</span>{t.ownerDoneAt ? <span className="tnum">Done {relTime(t.ownerDoneAt)}</span> : null}</div>
            {lu && lu.content ? <div className="ctxpreview">{lu.content}</div> : null}
          </button>
        );
      })}
    </div>
  );
}

// ---------------- Approvals (PM): owner-created tasks on new products ----------------
function ApprovalsView({ tasks, activity, dispName, onOpenTask }: { tasks: Task[]; activity: Activity[]; dispName: (id: string | null) => string; onOpenTask: (id: string) => void; }) {
  const list = [...tasks].sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || ""));
  return (
    <div className="pdlist" style={{ marginTop: 4 }}>
      {!list.length ? <div className="empty"><h3>Nothing to approve</h3><p>When an owner or reviewer creates a task under a product new to them, it appears here for you to approve or send back.</p></div> : list.map((t) => {
        const lu = lastUpdateFor(t.id, activity);
        return (
          <button key={t.id} className="pdtask" style={{ ["--sc" as string]: "var(--accent)" }} onClick={() => onOpenTask(t.id)}>
            <div className="pdtask-top"><span className="title">{t.title}</span><span className="awaitpill">Pending approval</span></div>
            <div className="meta"><span className="who">{t.createdBy || t.owner || "-"}</span><span>{dispName(t.productId)}</span>{t.createdAt ? <span className="tnum">Created {relTime(t.createdAt)}</span> : null}</div>
            {lu && lu.content ? <div className="ctxpreview">{lu.content}</div> : null}
          </button>
        );
      })}
    </div>
  );
}

type InviteRoleChoice = "PM" | "VIEWER" | "TASK_OWNER" | "REVIEWER";
function InviteModal({ tabs, isAdmin, onClose, flash }: { tabs?: React.ReactNode; isAdmin: boolean; onClose: () => void; flash: (m: string) => void; }) {
  const [role, setRole] = useState<InviteRoleChoice>("PM"); // the link pins the role; the invitee cannot change it
  const [firstName, setFirstName] = useState("");
  const [surname, setSurname] = useState("");
  const [linkName, setLinkName] = useState("");
  const [cands, setCands] = useState<{ users: string[]; unlinked: { label: string; count: number }[] }>({ users: [], unlinked: [] });
  const [teamId, setTeamId] = useState("");
  const [teamOpts, setTeamOpts] = useState<{ id: string; name: string; parentTeamId: string | null }[]>([]);
  const [mustPick, setMustPick] = useState(false); // a team lead must tie the invite to their team
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => { api("/api/invite/candidates").then((d) => setCands({ users: d.users || [], unlinked: d.unlinked || [] })).catch(() => {}); }, []);
  useEffect(() => { api("/api/teams/options").then((d) => { const ts = d.teams || []; setTeamOpts(ts); setMustPick(!!d.mustPick); if (d.mustPick && ts.length) setTeamId((cur) => cur || ts[0].id); }).catch(() => {}); }, []);
  // Warn if this person looks like someone already on ProdBoard.
  const dupUser = cands.users.find((u) => {
    const un = u.trim().toLowerCase();
    return un === firstName.trim().toLowerCase() || (!!linkName && un === linkName.trim().toLowerCase());
  });

  async function createLink() {
    setBusy(true);
    try {
      const d = await api("/api/invite", {
        method: "POST",
        body: JSON.stringify({
          role,
          firstName: firstName.trim() || undefined,
          surname: surname.trim() || undefined,
          linkName: linkName.trim() || undefined,
          teamId: teamId || null,
        }),
      });
      setUrl(d.url);
      flash("Invite link ready");
    } catch (e) { flash((e as Error).message); } finally { setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(url); flash("Invite link copied"); }
    catch { const el = document.getElementById("invite-url") as HTMLInputElement | null; if (el) { el.select(); } flash("Select and copy the link"); }
  }
  // Any change to the settings means the shown link no longer matches them.
  function onSetting<T>(setter: (v: T) => void) { return (v: T) => { setter(v); setUrl(""); }; }

  const inviteRoleLabel =
    role === "VIEWER" ? "Viewer (read-only)"
    : role === "PM" ? "Manager"
    : role === "TASK_OWNER" ? "Task owner"
    : "Reviewer";
  const named = [firstName.trim(), surname.trim()].filter(Boolean).join(" ");

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{tabs ? "Org settings" : "Invite a colleague"}</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>{tabs}
        <div className="dbody">
          <p className="lead" style={{ marginBottom: 14 }}>Create a link to invite someone. Everything below is optional. Whoever signs up joins your organization automatically, with the organization locked in; they just set their email and password.</p>

          <div className="field">
            <label htmlFor="invite-role">Invite as</label>
            <select id="invite-role" value={role} onChange={(e) => onSetting(setRole)(e.target.value as InviteRoleChoice)}>
              <option value="PM">Manager</option>
              {isAdmin && <option value="VIEWER">Viewer (read-only, whole organization)</option>}
              <option value="TASK_OWNER">Task owner (sees only their tasks)</option>
              <option value="REVIEWER">Reviewer (sees only tasks they review)</option>
            </select>
            <div className="hint" style={{ marginTop: 4 }}>The link sets this role; the person cannot change it when they sign up. A link can never grant admin.{isAdmin ? " You can also grant a task owner or reviewer viewer access later under Members." : " Only an admin can invite a Viewer."} Each link works once and expires after 7 days.</div>
          </div>

          {teamOpts.length > 0 && (
            <div className="field">
              <label htmlFor="invite-team">Team <span className="hint">{mustPick ? "(required)" : "(optional)"}</span></label>
              <select id="invite-team" value={teamId} onChange={(e) => onSetting(setTeamId)(e.target.value)}>
                {!mustPick && <option value="">No team</option>}
                {teamOpts.map((t) => {
                  const parent = t.parentTeamId ? teamOpts.find((x) => x.id === t.parentTeamId) : null;
                  return <option key={t.id} value={t.id}>{parent ? `${parent.name} / ${t.name}` : t.name}</option>;
                })}
              </select>
              <div className="hint" style={{ marginTop: 4 }}>{mustPick ? "Your invite is tied to your team; the new account joins it at signup." : "If set, the new account joins this team when they sign up. Leave as “No team” to place them later under Teams."}</div>
            </div>
          )}

          {cands.unlinked.length > 0 && (
            <div className="field">
              <label htmlFor="invite-link">Link to an existing person <span className="hint">(optional)</span></label>
              <select id="invite-link" value={linkName} onChange={(e) => { const v = e.target.value; onSetting(setLinkName)(v); if (v && !firstName.trim()) onSetting(setFirstName)(v.split(/\s+/)[0]); }}>
                <option value="">Not linking to anyone</option>
                {cands.unlinked.map((c) => <option key={c.label} value={c.label}>{c.label} ({c.count} task{c.count === 1 ? "" : "s"})</option>)}
              </select>
              <div className="hint" style={{ marginTop: 4 }}>People named on tasks who are not on ProdBoard yet. Pick one and their new account inherits those tasks when they sign up.</div>
            </div>
          )}

          <div className="two">
            <div className="field">
              <label htmlFor="invite-first">First name <span className="hint">(optional)</span></label>
              <input id="invite-first" value={firstName} onChange={(e) => onSetting(setFirstName)(e.target.value)} placeholder="Prefilled for them" />
            </div>
            <div className="field">
              <label htmlFor="invite-surname">Surname <span className="hint">(optional)</span></label>
              <input id="invite-surname" value={surname} onChange={(e) => onSetting(setSurname)(e.target.value)} placeholder="Prefilled for them" />
            </div>
          </div>
          <div className="hint" style={{ marginTop: -4, marginBottom: 10 }}>If you fill these, the signup form comes prefilled{named ? <> for <b>{named}</b></> : null}; they can still edit them.</div>
          {dupUser && <div className="ownerbadge off" style={{ marginBottom: 10 }}>Someone named <b>{dupUser}</b> is already on ProdBoard. Check before inviting a duplicate.</div>}

          {!url ? (
            <button className="btn primary sm" onClick={createLink} disabled={busy} style={{ width: "100%" }}>{busy ? "Creating…" : "Create invite link"}</button>
          ) : (
            <>
              <div className="field">
                <label htmlFor="invite-url">Invite link</label>
                <input id="invite-url" readOnly value={url} onFocus={(e) => e.currentTarget.select()} />
              </div>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
                <button className="btn ghost sm" onClick={createLink} disabled={busy}>New link</button>
                <button className="btn primary sm" onClick={copy}>Copy link</button>
              </div>
              <div className="hint" style={{ marginTop: 10 }}>This link invites as <b>{inviteRoleLabel}</b>{named ? <>, prefilled for <b>{named}</b>. Create a separate link for each person you name.</> : <>. It works once and expires in 7 days, so create one link per person.</>}{linkName ? <> It will link the new account to tasks assigned to <b>{linkName}</b>.</> : null}{teamId ? <> They will join the <b>{teamOpts.find((t) => t.id === teamId)?.name || "selected"}</b> team.</> : null}</div>
            </>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------- Members ----------------
const ROLE_CHECKS: [Role, string][] = [["ADMIN", "Admin"], ["PM", "Manager"], ["VIEWER", "Viewer"], ["TASK_OWNER", "Task owner"], ["REVIEWER", "Reviewer"]];
const ROLE_PRIORITY: Role[] = ["ADMIN", "PM", "VIEWER", "TASK_OWNER", "REVIEWER"];
// The roles a member currently holds (primary role plus any granted capabilities).
function rolesOf(m: Member): Set<Role> {
  if (m.role === "ADMIN") return new Set<Role>(["ADMIN"]);
  const s = new Set<Role>([m.role]);
  if (m.viewAll) s.add("VIEWER");
  if (m.capPm) s.add("PM");
  if (m.capOwner) s.add("TASK_OWNER");
  if (m.capReviewer) s.add("REVIEWER");
  return s;
}
// Collapse a chosen role set into a primary role plus additive capability flags.
function rolesPayload(set: Set<Role>) {
  const pri = ROLE_PRIORITY.find((r) => set.has(r)) || "VIEWER";
  return {
    role: pri,
    viewAll: set.has("VIEWER") && pri !== "VIEWER" && pri !== "ADMIN",
    capPm: set.has("PM") && pri !== "PM" && pri !== "ADMIN",
    capOwner: set.has("TASK_OWNER") && pri !== "TASK_OWNER" && pri !== "ADMIN",
    capReviewer: set.has("REVIEWER") && pri !== "REVIEWER" && pri !== "ADMIN",
  };
}

function MembersModal({ tabs, meId, onClose, flash }: { tabs?: React.ReactNode; meId: string; onClose: () => void; flash: (m: string) => void; }) {
  const [members, setMembers] = useState<Member[]>([]); const [loading, setLoading] = useState(true);
  const load = useCallback(async () => { try { setMembers((await api("/api/users")).users); } catch (e) { flash((e as Error).message); } finally { setLoading(false); } }, [flash]);
  useEffect(() => { load(); }, [load]);
  async function toggleRole(m: Member, role: Role, checked: boolean) {
    const next = rolesOf(m);
    if (role === "ADMIN") { if (checked) { next.clear(); next.add("ADMIN"); } else next.delete("ADMIN"); }
    else { if (checked) { next.add(role); next.delete("ADMIN"); } else next.delete(role); }
    if (next.size === 0) { flash("A member needs at least one role."); return; }
    try { await api("/api/users", { method: "PATCH", body: JSON.stringify({ userId: m.id, ...rolesPayload(next) }) }); await load(); flash("Roles updated"); }
    catch (e) { flash((e as Error).message); await load(); }
  }
  async function changeName(id: string, name: string, prev: string) {
    const n = name.trim();
    if (!n || n === prev) return;
    try { await api("/api/users", { method: "PATCH", body: JSON.stringify({ userId: id, name: n }) }); await load(); flash("Name updated"); } catch (e) { flash((e as Error).message); await load(); }
  }
  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{tabs ? "Org settings" : "Members"}</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>{tabs}
        <div className="dbody">
          <div className="hint" style={{ marginBottom: 10 }}>Tick every role a person should have; they can hold more than one and switch between them with the Mode selector. Admins manage everything. Managers create and update products and tasks. Viewers have read-only access to the whole organization. Task owners and reviewers see only their own work. A member’s name must match the Manager name on their products for scoping to work.</div>
          {loading ? <div className="hint">Loading…</div> : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {members.map((m) => {
                const have = rolesOf(m);
                const adminOnly = m.role === "ADMIN";
                return (
                <div className="prow" key={m.id}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <input defaultValue={m.name} aria-label={`Display name for ${m.email || m.name}`} onBlur={(e) => changeName(m.id, e.target.value, m.name)} style={{ fontWeight: 600, width: "100%", padding: "4px 6px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--surface-2)" }} />
                    <div className="hint">{m.email}{m.id === meId ? " · you" : ""}</div>
                  </div>
                  <div className="rolechecks">
                    {ROLE_CHECKS.map(([r, label]) => (
                      <label key={r} className={`rolechk${have.has(r) ? " on" : ""}`}>
                        <input type="checkbox" checked={have.has(r)} onChange={(e) => toggleRole(m, r, e.target.checked)} />
                        {label}
                      </label>
                    ))}
                  </div>
                  {adminOnly && <div className="hint" style={{ marginTop: 4 }}>Admin has full access, so the other roles do not apply.</div>}
                </div>
              ); })}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

// ---------------- Teams (admin) ----------------
type TeamMemberRow = { userId: string; isPrimary: boolean; status: string };
type TeamRow = { id: string; name: string; kind: string; parentTeamId: string | null; memberVisibility: string; membersSeeSubteams: boolean; defaultReviewerId: string | null; members: TeamMemberRow[]; leads: { userId: string; rank: number }[]; productCount: number; taskCount: number };
type TeamPerson = { id: string; name: string; email: string; role: Role };
type MemberDraft = { member: boolean; isPrimary: boolean; leadRank: number; pending: boolean };
type TeamDraft = { teamId: string; name: string; kind: string; parentTeamId: string | null; memberVisibility: string; membersSeeSubteams: boolean; defaultReviewerId: string | null; members: Record<string, MemberDraft> };
type PopAction = { label: string; primary?: boolean; onClick: () => void };
type Popup = { x: number; y: number; message: string; actions: PopAction[] };

function TeamsModal({ isAdmin, onClose, flash }: { isAdmin: boolean; onClose: () => void; flash: (m: string) => void; }) {
  const [teams, setTeams] = useState<TeamRow[]>([]);
  const [people, setPeople] = useState<TeamPerson[]>([]);
  const [loading, setLoading] = useState(true);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [draft, setDraft] = useState<TeamDraft | null>(null);
  const [pop, setPop] = useState<Popup | null>(null);
  const [cName, setCName] = useState("");
  const [cKind, setCKind] = useState<"PRODUCT" | "PROJECT">("PRODUCT");
  const [cParent, setCParent] = useState("");
  const [cErr, setCErr] = useState("");
  const [busy, setBusy] = useState(false);
  const lastClick = useRef({ x: 220, y: 200 });

  const load = useCallback(async () => {
    try { const r = await api("/api/admin/teams"); setTeams(r.teams); setPeople(r.people); }
    catch (e) { flash((e as Error).message); }
    finally { setLoading(false); }
  }, [flash]);
  useEffect(() => { load(); }, [load]);

  const inp = { padding: "4px 6px", border: "1px solid var(--border)", borderRadius: 6, background: "var(--surface-2)", width: 150 };
  const topLevel = teams.filter((t) => !t.parentTeamId);
  const childrenOf = (id: string) => teams.filter((t) => t.parentTeamId === id);
  const ordered: { t: TeamRow; depth: number }[] = [];
  topLevel.forEach((t) => { ordered.push({ t, depth: 0 }); childrenOf(t.id).forEach((c) => ordered.push({ t: c, depth: 1 })); });
  const seenIds = new Set(ordered.map((o) => o.t.id));
  teams.forEach((t) => { if (!seenIds.has(t.id)) ordered.push({ t, depth: 0 }); });

  // ---- popups (custom, amber, anchored near the last click) ----
  function showPop(message: string, actions: PopAction[]) {
    const x = Math.min(Math.max(8, lastClick.current.x), (typeof window !== "undefined" ? window.innerWidth : 1000) - 296);
    const y = Math.min(Math.max(8, lastClick.current.y), (typeof window !== "undefined" ? window.innerHeight : 800) - 180);
    setPop({ x, y, message, actions });
  }

  // ---- staged edits for the expanded team ----
  function draftFromTeam(t: TeamRow): TeamDraft {
    const members: Record<string, MemberDraft> = {};
    for (const p of people) {
      const m = t.members.find((mm) => mm.userId === p.id);
      members[p.id] = { member: !!m, isPrimary: !!m?.isPrimary, leadRank: t.leads.find((l) => l.userId === p.id)?.rank ?? 0, pending: m?.status === "pending" };
    }
    return { teamId: t.id, name: t.name, kind: t.kind, parentTeamId: t.parentTeamId, memberVisibility: t.memberVisibility, membersSeeSubteams: t.membersSeeSubteams, defaultReviewerId: t.defaultReviewerId, members };
  }
  function isDirty(): boolean {
    if (!draft) return false;
    const t = teams.find((x) => x.id === draft.teamId); if (!t) return false;
    if (draft.name.trim() !== t.name || draft.kind !== t.kind || (draft.parentTeamId || null) !== (t.parentTeamId || null)) return true;
    if (draft.memberVisibility !== t.memberVisibility || draft.membersSeeSubteams !== t.membersSeeSubteams || (draft.defaultReviewerId || null) !== (t.defaultReviewerId || null)) return true;
    for (const p of people) {
      const d = draft.members[p.id]; const m = t.members.find((mm) => mm.userId === p.id);
      const origMember = !!m, origPrim = !!m?.isPrimary, origRank = t.leads.find((l) => l.userId === p.id)?.rank ?? 0, origPending = m?.status === "pending";
      if (d.member !== origMember) return true;
      if (d.member && (d.isPrimary !== origPrim || d.leadRank !== origRank || d.pending !== origPending)) return true;
    }
    return false;
  }
  function patchDraft(patch: Partial<TeamDraft>) { setDraft((d) => (d ? { ...d, ...patch } : d)); }
  function patchMember(uid: string, patch: Partial<MemberDraft>) { setDraft((d) => (d ? { ...d, members: { ...d.members, [uid]: { ...d.members[uid], ...patch } } } : d)); }
  function setMemberIn(uid: string, inTeam: boolean) {
    setDraft((d) => { if (!d) return d; const cur = d.members[uid]; const next = inTeam ? { ...cur, member: true } : { ...cur, member: false, isPrimary: false, leadRank: 0, pending: false }; return { ...d, members: { ...d.members, [uid]: next } }; });
  }
  function setLeadRank(uid: string, rank: number) {
    setDraft((d) => {
      if (!d) return d; const members = { ...d.members };
      if (rank > 0) for (const k of Object.keys(members)) if (k !== uid && members[k].leadRank === rank) members[k] = { ...members[k], leadRank: 0 };
      members[uid] = { ...members[uid], leadRank: rank, member: rank > 0 ? true : members[uid].member };
      return { ...d, members };
    });
  }
  async function commitDraft(t: TeamRow, d: TeamDraft): Promise<string[]> {
    const body: Record<string, unknown> = {};
    if (d.name.trim() !== t.name) body.name = d.name.trim();
    if (d.kind !== t.kind) body.kind = d.kind;
    if ((d.parentTeamId || null) !== (t.parentTeamId || null)) body.parentTeamId = d.parentTeamId || null;
    if (d.memberVisibility !== t.memberVisibility) body.memberVisibility = d.memberVisibility;
    if (d.membersSeeSubteams !== t.membersSeeSubteams) body.membersSeeSubteams = d.membersSeeSubteams;
    if ((d.defaultReviewerId || null) !== (t.defaultReviewerId || null)) body.defaultReviewerId = d.defaultReviewerId || null;
    if (Object.keys(body).length) await api(`/api/admin/teams/${t.id}`, { method: "PATCH", body: JSON.stringify(body) });
    const added: string[] = [];
    for (const p of people) {
      const dm = d.members[p.id]; const m = t.members.find((mm) => mm.userId === p.id);
      const origMember = !!m, origPrim = !!m?.isPrimary, origPending = m?.status === "pending", origRank = t.leads.find((l) => l.userId === p.id)?.rank ?? 0;
      if (dm.member && !origMember) { await api(`/api/admin/teams/${t.id}/members`, { method: "POST", body: JSON.stringify({ userId: p.id }) }); added.push(p.id); }
      if (!dm.member && origMember) { await api(`/api/admin/teams/${t.id}/members?userId=${p.id}`, { method: "DELETE" }); continue; }
      if (dm.member) {
        if (origPending && !dm.pending) await api(`/api/admin/teams/${t.id}/members`, { method: "PATCH", body: JSON.stringify({ userId: p.id, status: "active" }) });
        if (dm.leadRank !== origRank) await api(`/api/admin/teams/${t.id}/members`, { method: "PATCH", body: JSON.stringify({ userId: p.id, leadRank: dm.leadRank || null }) });
        if (dm.isPrimary && !origPrim) await api(`/api/admin/teams/${t.id}/members`, { method: "PATCH", body: JSON.stringify({ userId: p.id, isPrimary: true }) });
      }
    }
    return added;
  }
  async function saveDraft(then?: () => void) {
    const d = draft; if (!d) { then?.(); return; }
    const t = teams.find((x) => x.id === d.teamId); if (!t) { setDraft(null); then?.(); return; }
    try {
      const added = await commitDraft(t, d);
      flash("Changes saved");
      const general = teams.find((x) => !x.parentTeamId && x.name.trim().toLowerCase() === "general");
      const delistable = general && general.id !== t.id ? added.filter((uid) => general.members.some((m) => m.userId === uid)) : [];
      setDraft(null);
      await load();
      then?.();
      if (delistable.length && general) {
        const names = delistable.map((uid) => people.find((p) => p.id === uid)?.name || "someone").join(", ");
        showPop(`Also remove ${names} from the General team? They were placed there by default.`, [
          { label: "Keep in General", onClick: () => setPop(null) },
          { label: "Remove", primary: true, onClick: async () => { setPop(null); for (const uid of delistable) { try { await api(`/api/admin/teams/${general.id}/members?userId=${uid}`, { method: "DELETE" }); } catch (e) { flash((e as Error).message); } } await load(); } },
        ]);
      }
    } catch (e) { flash((e as Error).message); await load(); }
  }
  function openTeam(t: TeamRow | null) { if (!t) { setExpanded(null); setDraft(null); return; } setExpanded(t.id); setDraft(draftFromTeam(t)); }
  function guardThen(proceed: () => void) {
    if (draft && isDirty()) {
      showPop("You have unsaved changes to this team. Save them or discard?", [
        { label: "Cancel", onClick: () => setPop(null) },
        { label: "Discard", onClick: () => { setPop(null); setDraft(null); proceed(); } },
        { label: "Save", primary: true, onClick: () => { setPop(null); saveDraft(proceed); } },
      ]);
    } else proceed();
  }
  function closeGuarded() { guardThen(() => onClose()); }

  async function createTeam() {
    const name = cName.trim();
    if (!name) { setCErr("Give the team a name."); return; }
    setBusy(true); setCErr("");
    try {
      await api("/api/admin/teams", { method: "POST", body: JSON.stringify({ name, kind: cKind, parentTeamId: cParent || null }) });
      setCName(""); setCParent(""); setCKind("PRODUCT");
      await load(); flash("Team created");
    } catch (e) { setCErr((e as Error).message); } finally { setBusy(false); }
  }
  async function reallyDeleteTeam(t: TeamRow) {
    try { await api(`/api/admin/teams/${t.id}`, { method: "DELETE" }); if (expanded === t.id) openTeam(null); await load(); flash("Team deleted"); }
    catch (e) { flash((e as Error).message); }
  }
  function askDeleteTeam(t: TeamRow) {
    showPop(`Delete team "${t.name}"? Its ${t.productCount} product(s) and ${t.taskCount} task(s) stay but lose their team, and members and leads on it are cleared.`, [
      { label: "Cancel", onClick: () => setPop(null) },
      { label: "Delete team", primary: true, onClick: () => { setPop(null); reallyDeleteTeam(t); } },
    ]);
  }

  return (
    <>
      <div className="scrim" onClick={(e) => { lastClick.current = { x: e.clientX, y: e.clientY }; closeGuarded(); }} />
      <div className="modal" role="dialog" aria-modal="true" onMouseDownCapture={(e) => { lastClick.current = { x: e.clientX, y: e.clientY }; }}>
        <div className="dhead"><h2>Teams</h2><button className="iconbtn" onClick={closeGuarded} aria-label="Close">✕</button></div>
        <div className="dbody">
          <div className="hint" style={{ marginBottom: 10 }}>Build your team structure (up to two levels) and put people in teams. Make your changes to a team, then press Save changes. Every member manages their own work; a team lead sees and edits everything in their team and its sub-teams. One person has one primary team. Products and tasks keep working throughout; nothing is deleted when you reorganise.</div>

          {isAdmin && (
            <div style={{ border: "1px solid var(--border)", borderRadius: 8, padding: 10, marginBottom: 12 }}>
              <div className="hint" style={{ fontWeight: 600, marginBottom: 6 }}>Add a team</div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 8, alignItems: "center" }}>
                <input placeholder="Team name" value={cName} onChange={(e) => { setCName(e.target.value); setCErr(""); }} style={{ ...inp, width: 180 }} />
                <select value={cKind} onChange={(e) => setCKind(e.target.value as "PRODUCT" | "PROJECT")} style={{ ...inp, width: 120 }}>
                  <option value="PRODUCT">Product</option>
                  <option value="PROJECT">Project</option>
                </select>
                <select value={cParent} onChange={(e) => setCParent(e.target.value)} style={{ ...inp, width: 170 }}>
                  <option value="">Top level (no parent)</option>
                  {topLevel.map((p) => <option key={p.id} value={p.id}>under {p.name}</option>)}
                </select>
                <button className="btn sm" disabled={busy} onClick={createTeam}>Add</button>
              </div>
              {cErr && <div className="hint" style={{ color: "var(--s-blocked)", marginTop: 6 }}>{cErr}</div>}
            </div>
          )}

          {loading ? <div className="hint">Loading…</div> : teams.length === 0 ? <div className="hint">No teams yet. Add your first one above.</div> : (
            <div>
              {ordered.map(({ t, depth }) => {
                const open = expanded === t.id;
                const d = open ? draft : null;
                const memberIds = new Set(t.members.map((m) => m.userId));
                const dirty = open && isDirty();
                return (
                  <div key={t.id} style={{ marginLeft: depth * 18, border: "1px solid var(--border)", borderRadius: 8, marginBottom: 8, background: "var(--surface)" }}>
                    <div className="prow" style={{ cursor: "pointer", padding: "8px 12px" }} onClick={() => guardThen(() => openTeam(open ? null : t))}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <b>{t.name}</b>{" "}
                        <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 999, border: "1px solid var(--border)", color: "var(--muted)" }}>{t.kind === "PROJECT" ? "Project" : "Product"}</span>
                        <div className="hint">{memberIds.size} member{memberIds.size === 1 ? "" : "s"} · {t.leads.length} lead{t.leads.length === 1 ? "" : "s"} · {t.productCount} product{t.productCount === 1 ? "" : "s"} · {t.taskCount} task{t.taskCount === 1 ? "" : "s"}</div>
                      </div>
                      <span className="hint">{open ? "▴" : "▾"}</span>
                    </div>
                    {open && d && (
                      <div style={{ padding: "0 12px 12px" }} onClick={(e) => e.stopPropagation()}>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 10 }}>
                          {isAdmin && (<>
                            <label className="hint">Name<br /><input value={d.name} onChange={(e) => patchDraft({ name: e.target.value })} style={inp} /></label>
                            <label className="hint">Kind<br /><select value={d.kind} onChange={(e) => patchDraft({ kind: e.target.value })} style={inp}><option value="PRODUCT">Product</option><option value="PROJECT">Project</option></select></label>
                            <label className="hint">Parent<br />
                              <select value={d.parentTeamId || ""} onChange={(e) => patchDraft({ parentTeamId: e.target.value || null })} style={inp}>
                                <option value="">Top level (no parent)</option>
                                {topLevel.filter((p) => p.id !== t.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </select>
                            </label>
                          </>)}
                          <label className="hint">Default reviewer<br />
                            <select value={d.defaultReviewerId || ""} onChange={(e) => patchDraft({ defaultReviewerId: e.target.value || null })} style={inp}>
                              <option value="">No default reviewer</option>
                              {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                            </select>
                          </label>
                        </div>
                        <div style={{ display: "flex", flexWrap: "wrap", gap: 16, marginBottom: 10 }}>
                          <label className="hint" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            Members see
                            <select value={d.memberVisibility} onChange={(e) => patchDraft({ memberVisibility: e.target.value })} style={{ ...inp, width: "auto" }}>
                              <option value="ALL">all team tasks</option>
                              <option value="OWN">only their own</option>
                            </select>
                          </label>
                          <label className="hint" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                            <input type="checkbox" checked={d.membersSeeSubteams} onChange={(e) => patchDraft({ membersSeeSubteams: e.target.checked })} />
                            Members also see sub-teams&apos; tasks
                          </label>
                        </div>
                        <div className="hint" style={{ marginBottom: 4, fontWeight: 600 }}>Members</div>
                        <div style={{ display: "flex", flexDirection: "column", gap: 2, maxHeight: 240, overflow: "auto" }}>
                          {people.map((p) => {
                            const dm = d.members[p.id];
                            return (
                              <div key={p.id} className="prow" style={{ padding: "4px 0" }}>
                                <label style={{ flex: 1, minWidth: 0, display: "flex", alignItems: "center", gap: 8 }}>
                                  <input type="checkbox" checked={dm.member} onChange={(e) => setMemberIn(p.id, e.target.checked)} />
                                  <span>{p.name}{dm.pending ? <span className="hint"> · pending</span> : null}</span>
                                </label>
                                {dm.member && (
                                  <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                                    {dm.pending && <button className="linklike" onClick={() => patchMember(p.id, { pending: false })}>Approve</button>}
                                    <label className={`rolechk${dm.isPrimary ? " on" : ""}`} title="Primary team"><input type="radio" name={`prim-${p.id}`} checked={dm.isPrimary} onChange={() => patchMember(p.id, { isPrimary: true })} />Primary</label>
                                    <label className={`rolechk${dm.leadRank ? " on" : ""}`} title="Team lead (1 = most senior)" style={{ display: "flex", alignItems: "center", gap: 4 }}>
                                      Lead
                                      <select value={dm.leadRank} onChange={(e) => setLeadRank(p.id, Number(e.target.value))} style={{ padding: "1px 4px", border: "1px solid var(--border)", borderRadius: 4, background: "var(--surface-2)" }}>
                                        <option value={0}>No</option>
                                        <option value={1}>1</option>
                                        <option value={2}>2</option>
                                        <option value={3}>3</option>
                                      </select>
                                    </label>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                        <div style={{ marginTop: 12, display: "flex", gap: 8, alignItems: "center" }}>
                          <button className="btn sm" disabled={!dirty} onClick={() => saveDraft(() => openTeam(null))} style={{ background: dirty ? "#16a34a" : undefined, borderColor: dirty ? "#16a34a" : undefined, color: dirty ? "#fff" : undefined }}>Save changes</button>
                          {isAdmin && <button className="btn ghost sm" onClick={() => askDeleteTeam(t)}>Delete team</button>}
                          {dirty && <span className="hint">Unsaved changes</span>}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
      {pop && (
        <>
          <div style={{ position: "fixed", inset: 0, zIndex: 60 }} onClick={() => setPop(null)} />
          <div style={{ position: "fixed", left: pop.x, top: pop.y, zIndex: 61, width: 280, background: "var(--surface)", border: "1.5px solid #f59e0b", borderLeft: "5px solid #f59e0b", borderRadius: 10, boxShadow: "0 12px 32px rgba(0,0,0,.3)", padding: 12 }}>
            <div style={{ fontSize: 13, marginBottom: 12, color: "var(--text)" }}>{pop.message}</div>
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
              {pop.actions.map((a, i) => (
                <button key={i} className="btn sm" onClick={a.onClick} style={a.primary ? { background: "#f59e0b", borderColor: "#f59e0b", color: "#1a1200" } : undefined}>{a.label}</button>
              ))}
            </div>
          </div>
        </>
      )}
    </>
  );
}

// ---------------- Org settings (admin) ----------------
type OrgUser = { id: string; name: string; email: string; role: Role; lockedAt: string | null; mustChangeEmail?: boolean; domainExempt?: boolean };

function emailDom(email: string): string { return (email.split("@").pop() || "").toLowerCase(); }

function OrgSettingsModal({ tabs, meId, onClose, flash }: { tabs?: React.ReactNode; meId: string; onClose: () => void; flash: (m: string) => void }) {
  const [users, setUsers] = useState<OrgUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [domains, setDomains] = useState<string[]>([]);
  const [savedDomains, setSavedDomains] = useState<string[]>([]);
  const [domainInput, setDomainInput] = useState("");
  const [savingDomains, setSavingDomains] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [reconBusy, setReconBusy] = useState(false);
  const [classification, setClassification] = useState("Internal");
  const [savedClassification, setSavedClassification] = useState("Internal");
  const [savingClass, setSavingClass] = useState(false);
  const [byEmail, setByEmail] = useState(false);
  const [savingByEmail, setSavingByEmail] = useState(false);
  const [orgName, setOrgName] = useState("");
  const [orgCounts, setOrgCounts] = useState<{ members: number; products: number; tasks: number } | null>(null);

  const load = useCallback(async () => {
    try {
      const [u, o] = await Promise.all([api("/api/users"), api("/api/admin/org")]);
      setUsers(u.users || []);
      setDomains(o.allowedDomains || []);
      setSavedDomains(o.allowedDomains || []);
      setClassification(o.emailClassification || "Internal");
      setSavedClassification(o.emailClassification || "Internal");
      setByEmail(!!o.requestUpdateByEmail);
      setOrgName(o.name || "");
      setOrgCounts(o.counts || null);
    } catch (e) { flash((e as Error).message); } finally { setLoading(false); }
  }, [flash]);
  useEffect(() => { load(); }, [load]);

  const dirty = domains.join(",") !== savedDomains.join(",");

  function addDomain() {
    const d = domainInput.trim().toLowerCase().replace(/^@/, "");
    if (!d) return;
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(d)) { flash("That does not look like a domain (e.g. acme.com)."); return; }
    if (domains.includes(d)) { setDomainInput(""); return; }
    setDomains([...domains, d]);
    setDomainInput("");
  }
  function removeDomain(d: string) { setDomains(domains.filter((x) => x !== d)); }

  async function saveDomains() {
    setSavingDomains(true);
    try {
      const r = await api("/api/admin/org", { method: "PATCH", body: JSON.stringify({ allowedDomains: domains }) });
      setDomains(r.allowedDomains || []);
      setSavedDomains(r.allowedDomains || []);
      flash((r.allowedDomains || []).length ? "Domain rule saved" : "Domain rule cleared (all domains allowed)");
    } catch (e) { flash((e as Error).message); } finally { setSavingDomains(false); }
  }

  async function saveClassification() {
    const v = classification.trim();
    if (!v) { flash("Enter a classification label, e.g. Internal."); return; }
    setSavingClass(true);
    try {
      const r = await api("/api/admin/org", { method: "PATCH", body: JSON.stringify({ emailClassification: v }) });
      setClassification(r.emailClassification); setSavedClassification(r.emailClassification);
      flash("Email classification saved");
    } catch (e) { flash((e as Error).message); } finally { setSavingClass(false); }
  }

  async function toggleByEmail(on: boolean) {
    setSavingByEmail(true); setByEmail(on);
    try {
      const r = await api("/api/admin/org", { method: "PATCH", body: JSON.stringify({ requestUpdateByEmail: on }) });
      setByEmail(!!r.requestUpdateByEmail);
      flash(r.requestUpdateByEmail ? "Update requests to owners without an account turned on" : "Update requests to owners without an account turned off");
    } catch (e) { setByEmail(!on); flash((e as Error).message); } finally { setSavingByEmail(false); }
  }

  // Every non-admin whose email is outside the saved rule, whatever their
  // current disposition. Allowed (exempt) people stay listed so an admin can
  // revoke the exemption later; the allow/require actions are live toggles.
  const outside = savedDomains.length
    ? users.filter((u) => u.role !== "ADMIN" && !savedDomains.includes(emailDom(u.email)))
    : [];

  function togglePick(id: string) {
    setPicked((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  }
  async function reconcile(action: "allow" | "require") {
    const ids = Array.from(picked).filter((id) => outside.some((u) => u.id === id));
    if (!ids.length) { flash("Select at least one person first."); return; }
    setReconBusy(true);
    try {
      await api("/api/admin/users/reconcile", { method: "POST", body: JSON.stringify({ userIds: ids, action }) });
      setPicked(new Set());
      await load();
      flash(action === "allow" ? "Selected people allowed to stay" : "Selected people must change their email");
    } catch (e) { flash((e as Error).message); } finally { setReconBusy(false); }
  }

  async function setLocked(u: OrgUser, locked: boolean) {
    try { await api(`/api/admin/users/${u.id}/lock`, { method: "POST", body: JSON.stringify({ locked }) }); await load(); flash(locked ? `${u.name} locked out` : `${u.name} unlocked`); }
    catch (e) { flash((e as Error).message); }
  }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{tabs ? "Org settings" : "Org settings"}</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>{tabs}
        <div className="dbody">
          {/* Email domains */}
          <div className="hint" style={{ fontWeight: 600, margin: "2px 0 4px" }}>Email domains</div>
          <div className="hint" style={{ marginBottom: 8 }}>Restrict who can join and which email addresses members may use. Leave this empty to allow any domain. New sign-ups and email changes that do not match are blocked.</div>
          {loading ? <div className="hint">Loading…</div> : (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6, marginBottom: 8 }}>
                {domains.length ? domains.map((d) => (
                  <span key={d} style={{ display: "inline-flex", alignItems: "center", gap: 6, padding: "3px 8px", borderRadius: 999, background: "var(--surface-2)", border: "1px solid var(--border)", fontSize: 13 }}>
                    @{d}
                    <button className="iconbtn" style={{ fontSize: 12, lineHeight: 1 }} onClick={() => removeDomain(d)} aria-label={`Remove ${d}`}>✕</button>
                  </span>
                )) : <span className="hint">All domains allowed.</span>}
              </div>
              <div style={{ display: "flex", gap: 6 }}>
                <input value={domainInput} onChange={(e) => setDomainInput(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addDomain(); } }} placeholder="acme.com" style={{ flex: 1 }} />
                <button className="btn sm" onClick={addDomain} disabled={!domainInput.trim()}>Add</button>
                <button className="btn primary sm" onClick={saveDomains} disabled={!dirty || savingDomains}>{savingDomains ? "Saving…" : "Save"}</button>
              </div>

              {/* Reconcile existing users against the saved rule */}
              {outside.length > 0 && (
                <div style={{ marginTop: 14, padding: 10, borderRadius: 8, border: "1px solid var(--border)", background: "var(--surface-2)" }}>
                  <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 2 }}>{outside.length} {outside.length === 1 ? "member is" : "members are"} outside the domain rule</div>
                  <div className="hint" style={{ marginBottom: 8 }}>Select people, then allow them to keep their current email or require them to switch to an approved address. You can change your mind at any time: allowing someone now does not stop you requiring a change later.</div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 2, marginBottom: 8 }}>
                    {outside.map((u) => (
                      <label key={u.id} className="prow" style={{ padding: "5px 0", cursor: "pointer", alignItems: "center" }}>
                        <input type="checkbox" checked={picked.has(u.id)} onChange={() => togglePick(u.id)} style={{ marginRight: 8 }} />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <b>{u.name}</b>
                          {u.domainExempt
                            ? <span style={{ fontSize: 11, marginLeft: 6, padding: "1px 6px", borderRadius: 999, background: "#16a34a", color: "#fff" }}>Allowed</span>
                            : u.mustChangeEmail
                              ? <span style={{ fontSize: 11, marginLeft: 6, padding: "1px 6px", borderRadius: 999, background: "#f59e0b", color: "#1a1200" }}>Must change</span>
                              : <span style={{ fontSize: 11, marginLeft: 6, padding: "1px 6px", borderRadius: 999, background: "var(--border)", color: "var(--text)" }}>Not reviewed</span>}
                          <div className="hint">{u.email} · {roleLabel(u.role)}</div>
                        </div>
                      </label>
                    ))}
                  </div>
                  <div style={{ display: "flex", gap: 6, justifyContent: "flex-end" }}>
                    <button className="btn sm" onClick={() => reconcile("allow")} disabled={reconBusy || !picked.size}>Allow to stay</button>
                    <button className="btn primary sm" onClick={() => reconcile("require")} disabled={reconBusy || !picked.size}>Require email change</button>
                  </div>
                </div>
              )}
            </>
          )}

          {/* Email classification */}
          <div className="hint" style={{ fontWeight: 600, margin: "18px 0 4px" }}>Email classification</div>
          <div className="hint" style={{ marginBottom: 8 }}>The label printed at the top and bottom of task emails sent outside the app, such as update requests (for example Internal, Confidential or Restricted).</div>
          {loading ? <div className="hint">Loading…</div> : (
            <div style={{ display: "flex", gap: 6 }}>
              <input value={classification} onChange={(e) => setClassification(e.target.value)} maxLength={40} placeholder="Internal" style={{ flex: 1 }} />
              <button className="btn primary sm" onClick={saveClassification} disabled={savingClass || classification.trim() === savedClassification}>{savingClass ? "Saving…" : "Save"}</button>
            </div>
          )}

          {/* Update requests */}
          <div className="hint" style={{ fontWeight: 600, margin: "18px 0 4px" }}>Update requests</div>
          <div className="hint" style={{ marginBottom: 8 }}>Managers can always request an update from a task owner who has a ProdBoard account and is linked to the task.</div>
          {loading ? <div className="hint">Loading…</div> : (
            <label className="checkrow" style={{ marginBottom: 0 }}>
              <input type="checkbox" checked={byEmail} disabled={savingByEmail} onChange={(e) => toggleByEmail(e.target.checked)} />
              <span>Also allow requests to owners without an account
                <span className="choicesub">The manager types the owner's email. The owner answers from the email and is offered a ProdBoard account. Off by default.</span>
              </span>
            </label>
          )}

          {/* Member access */}
          <div className="hint" style={{ fontWeight: 600, margin: "18px 0 4px" }}>Member access</div>
          <div className="hint" style={{ marginBottom: 8 }}>Lock or unlock accounts. A locked person is blocked immediately on their next action and signed out within a few seconds, and cannot get back in until you unlock them.</div>
          {loading ? <div className="hint">Loading…</div> : (
            <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              {users.map((u) => (
                <div key={u.id} className="prow" style={{ padding: "6px 0" }}>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <b>{u.name}</b>{u.id === meId ? <span className="hint"> (you)</span> : null}
                    {u.lockedAt ? <span style={{ fontSize: 11, marginLeft: 6, padding: "1px 6px", borderRadius: 999, background: "#dc2626", color: "#fff" }}>Locked</span> : null}
                    <div className="hint">{u.email} · {roleLabel(u.role)}</div>
                  </div>
                  {u.id !== meId && (
                    u.lockedAt
                      ? <button className="btn sm" onClick={() => setLocked(u, false)}>Unlock</button>
                      : <button className="btn ghost sm" onClick={() => setLocked(u, true)}>Lock out</button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Danger zone: export and delete the organisation. Always last. */}
          <DangerZone orgName={orgName} counts={orgCounts} loading={loading} flash={flash} />
        </div>
      </div>
    </>
  );
}

// ---------------- Feature alerts (admin) ----------------
const ALERT_AUD: [string, string][] = [["all", "Everyone"], ["pm", "Managers"], ["owner", "Task owners"], ["reviewer", "Reviewers"], ["viewer", "Viewers"]];
function audienceLabel(aud: string[]): string {
  if (!aud || !aud.length || aud.includes("all")) return "Everyone";
  return aud.map((a) => ALERT_AUD.find(([k]) => k === a)?.[1] || a).join(", ");
}
function FeatureAlertsModal({ tabs, onClose, flash, onChanged }: { tabs?: React.ReactNode; onClose: () => void; flash: (m: string) => void; onChanged: () => void; }) {
  type Row = { id: string; title: string; body: string; linkUrl: string | null; linkLabel: string | null; audience: string[]; active: boolean; dismissals: number; createdAt: string };
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(true);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [linkLabel, setLinkLabel] = useState("");
  const [aud, setAud] = useState<Set<string>>(new Set(["all"]));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const load = useCallback(async () => { try { setRows((await api("/api/feature-alerts?manage=1")).alerts || []); } catch (e) { flash((e as Error).message); } finally { setLoading(false); } }, [flash]);
  useEffect(() => { load(); }, [load]);

  function toggleAud(k: string) {
    setAud((cur) => {
      const n = new Set(cur);
      if (k === "all") return new Set(["all"]);
      n.delete("all");
      if (n.has(k)) n.delete(k); else n.add(k);
      if (n.size === 0) n.add("all");
      return n;
    });
  }
  async function create() {
    if (!title.trim() || !body.trim()) { setErr("Give the alert a title and a message."); return; }
    if (linkUrl.trim() && !/^https?:\/\//i.test(linkUrl.trim())) { setErr("A link must start with http:// or https://."); return; }
    setErr(""); setBusy(true);
    try {
      await api("/api/feature-alerts", { method: "POST", body: JSON.stringify({ title, body, linkUrl: linkUrl.trim() || undefined, linkLabel: linkLabel.trim() || undefined, audience: Array.from(aud) }) });
      setTitle(""); setBody(""); setLinkUrl(""); setLinkLabel(""); setAud(new Set(["all"]));
      await load(); onChanged(); flash("Feature alert posted");
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  async function toggleActive(r: Row) { try { await api(`/api/feature-alerts/${r.id}`, { method: "PATCH", body: JSON.stringify({ active: !r.active }) }); await load(); onChanged(); } catch (e) { flash((e as Error).message); } }
  async function remove(r: Row) { try { await api(`/api/feature-alerts/${r.id}`, { method: "DELETE" }); await load(); onChanged(); flash("Alert deleted"); } catch (e) { flash((e as Error).message); } }

  return (
    <>
      <div className="scrim" onClick={onClose} />
      <div className="modal" role="dialog" aria-modal="true">
        <div className="dhead"><h2>{tabs ? "Org settings" : "Feature alerts"}</h2><button className="iconbtn" onClick={onClose} aria-label="Close">✕</button></div>{tabs}
        <div className="dbody">
          <p className="lead" style={{ marginBottom: 12 }}>Announce a new feature to the people it matters to. Each person sees it until they dismiss it.</p>
          <div className="field req"><label htmlFor="fld-title">Title</label><input id="fld-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Reviewers can now add notes" maxLength={160} /></div>
          <div className="field req"><label htmlFor="fld-message">Message</label><textarea id="fld-message" value={body} onChange={(e) => setBody(e.target.value)} rows={3} placeholder="What changed and what to do with it" maxLength={2000} /></div>
          <div className="two">
            <div className="field"><label htmlFor="fld-link-optional">Link <span className="hint">(optional)</span></label><input id="fld-link-optional" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://…" /></div>
            <div className="field"><label htmlFor="fld-link-label-optional">Link label <span className="hint">(optional)</span></label><input id="fld-link-label-optional" value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} placeholder="Learn more" /></div>
          </div>
          <div className="field"><span className="flabel" id="fld-aud-label">Who should see it</span>
            <div className="rolechecks" role="group" aria-labelledby="fld-aud-label">
              {ALERT_AUD.map(([k, label]) => (
                <label key={k} className={`rolechk${aud.has(k) ? " on" : ""}`}>
                  <input type="checkbox" checked={aud.has(k)} onChange={() => toggleAud(k)} />
                  {label}
                </label>
              ))}
            </div>
          </div>
          {err && <div className="err" role="alert">{err}</div>}
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 4 }}><button className="btn primary sm" onClick={create} disabled={busy}>{busy ? "Posting…" : "Post alert"}</button></div>

          <div className="hist" style={{ marginTop: 18 }}>
            <h3>Posted alerts ({rows.length})</h3>
            {loading ? <div className="hint">Loading…</div> : !rows.length ? <div className="hint">No alerts yet.</div> : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
                {rows.map((r) => (
                  <div className="prow" key={r.id}>
                    <div className="prow-top">
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{r.title}{!r.active ? <span className="hint"> · inactive</span> : null}</div>
                        <div className="hint">{audienceLabel(r.audience)} · {r.dismissals} dismissed</div>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button className="btn sm" onClick={() => toggleActive(r)}>{r.active ? "Deactivate" : "Reactivate"}</button>
                        <button className="btn ghost sm" onClick={() => remove(r)}>Delete</button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
