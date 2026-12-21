// The address of each dashboard view, so a view can be bookmarked, shared and
// reached with Back. Addresses end up in browser history, server logs and chat,
// so they hold record ids only: never a person's name or search text.
export type MainView = "board" | "myproducts" | "mytasks" | "myreviews" | "products" | "sheet" | "report" | "activity" | "feedbacks" | "approvals";

const VIEWS: MainView[] = ["board", "myproducts", "mytasks", "myreviews", "products", "sheet", "report", "activity", "feedbacks", "approvals"];
const STATUSES = ["NOT_STARTED", "IN_PROGRESS", "BLOCKED", "IN_REVIEW", "COMPLETE", "OVERDUE"];

export type ViewLink = {
  view?: MainView;
  productBoard?: string; // product id, when a single product's board is open
  team?: string; // team / function label (there is no id for these)
  product?: string; // product id
  owner?: string; // user id
  manager?: string; // user id
  request?: string; // id of a task on the service request
  status?: string;
  asof?: string; // YYYY-MM-DD
  from?: string; // report period
  to?: string;
};

const isId = (v: string) => /^[\w-]{1,64}$/.test(v);
const isDay = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(new Date(`${v}T12:00:00`).getTime());
const CHECK: { [K in keyof Required<ViewLink>]: (v: string) => boolean } = {
  view: (v) => (VIEWS as string[]).includes(v),
  productBoard: isId,
  team: (v) => v.length <= 80,
  product: isId,
  owner: isId,
  manager: isId,
  request: isId,
  status: (v) => STATUSES.includes(v),
  asof: isDay,
  from: isDay,
  to: isDay,
};
const KEYS = Object.keys(CHECK) as (keyof ViewLink)[];

// "?view=board&status=OVERDUE". Empty and invalid values are left out.
export function buildQuery(link: ViewLink): string {
  const p = new URLSearchParams();
  KEYS.forEach((k) => { const v = link[k]; if (v && CHECK[k](v)) p.set(k, v); });
  const s = p.toString();
  return s ? `?${s}` : "";
}

// Reads only the keys above, and drops any value that is not well formed.
export function parseQuery(search: string): ViewLink {
  const p = new URLSearchParams(search);
  const out: Record<string, string> = {};
  KEYS.forEach((k) => { const v = p.get(k); if (v && CHECK[k](v)) out[k] = v; });
  return out as ViewLink;
}
