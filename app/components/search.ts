import { Product, Task } from "./helpers";

// App-wide search (UI-10). It only ever looks through the tasks and products
// already loaded for this person, which the server limits to what they may see.
export type SearchHit = { kind: "product"; id: string; product: Product } | { kind: "task"; id: string; task: Task };
export type SearchResult = { products: Product[]; tasks: Task[]; productTotal: number; taskTotal: number };

// Ignore case and accents, so "Adé" and "ade" match.
export function fold(s?: string | null): string {
  return (s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// Lower is better; -1 means no match. Every word must appear somewhere; matches
// in the name rank above matches in the other fields.
function score(words: string[], name: string, rest: string): number {
  const n = fold(name), all = `${n} ${fold(rest)}`;
  if (!words.every((w) => all.includes(w))) return -1;
  const phrase = words.join(" ");
  if (n === phrase) return 0;
  if (n.startsWith(phrase)) return 1;
  if (n.includes(phrase)) return 2;
  if (words.every((w) => n.includes(w))) return 3;
  // A word that starts a word in the name beats one buried inside another
  // ("late" in "Late sign-off", not in "template").
  return n.split(/[^\p{L}\p{N}]+/u).some((x) => words.some((w) => x.startsWith(w))) ? 4 : 5;
}
function rank<T>(items: T[], words: string[], name: (t: T) => string, rest: (t: T) => string, tie: (a: T, b: T) => number): T[] {
  return items.map((item) => ({ item, s: score(words, name(item), rest(item)) })).filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || tie(a.item, b.item)).map((x) => x.item);
}

export function searchWork(query: string, tasks: Task[], products: Product[], limits = { products: 5, tasks: 12 }): SearchResult {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return { products: [], tasks: [], productTotal: 0, taskTotal: 0 };
  const names = new Map(products.map((p) => [p.id, p.name]));
  const p = rank(products, words, (x) => x.name, (x) => `${x.type || ""} ${x.pm || ""}`,
    (a, b) => Number(!!a.decommissioned) - Number(!!b.decommissioned) || a.name.localeCompare(b.name));
  // Finished work comes after open work; then the most recently updated first.
  const t = rank(tasks, words, (x) => x.title,
    (x) => [x.owner, x.reviewer, x.productId ? names.get(x.productId) : "", x.serviceRequest, x.team, x.blocker, x.context].join(" "),
    (a, b) => Number(a.status === "COMPLETE") - Number(b.status === "COMPLETE") || (b.updatedAt || "").localeCompare(a.updatedAt || ""));
  return { products: p.slice(0, limits.products), tasks: t.slice(0, limits.tasks), productTotal: p.length, taskTotal: t.length };
}
