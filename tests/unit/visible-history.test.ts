// Unit tests for who may see which work, and for older history. No database needed.
// Run: npx tsx --test tests/unit/visible-history.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Activity, Task, addDaysYMD, effectiveStatus, historyNeeded, mergeActivity, todayYMD } from "../../app/components/helpers";
import { Viewer, visibleWork } from "../../lib/visibleCore";

const products = [{ id: "p1", pm: "Ada Obi" }, { id: "p2", pm: "Tunde" }, { id: "p3", pm: null }];
const tasks = [
  { id: "ada-product", productId: "p1" },
  { id: "tunde-product", productId: "p2" },
  { id: "kemi-owns", productId: "p2", ownerUserId: "kemi" },
  { id: "kemi-reviews", productId: "p3", reviewerUserId: "kemi" },
  { id: "pending", productId: "p1", ownerUserId: "kemi", pending: true },
];
const see = (v: Partial<Viewer>) => {
  const r = visibleWork({ uid: "x", name: "Nobody", admin: false, viewAll: false, manages: false, ...v }, products, tasks);
  return { tasks: r.tasks.map((t) => t.id), products: r.products.map((p) => p.id) };
};

test("an admin sees everything; a viewer sees everything but pending tasks", () => {
  assert.equal(see({ admin: true, viewAll: true }).tasks.length, 5);
  assert.deepEqual(see({ viewAll: true }).tasks, ["ada-product", "tunde-product", "kemi-owns", "kemi-reviews"]);
});

test("a manager sees their products, matched by name, and nothing else", () => {
  assert.deepEqual(see({ name: " ada obi", manages: true }), { tasks: ["ada-product", "pending"], products: ["p1"] });
});

test("an owner or reviewer sees only their own tasks and those tasks' products", () => {
  assert.deepEqual(see({ uid: "kemi", name: "Kemi" }), { tasks: ["kemi-owns", "kemi-reviews", "pending"], products: ["p1", "p2", "p3"] });
  assert.deepEqual(see({ uid: "stranger" }), { tasks: [], products: [] });
});

test("sharing a manager's name gives nothing without the manager role", () => {
  assert.deepEqual(see({ name: "Ada Obi" }).tasks, []);
});

const day = (n: number) => addDaysYMD(todayYMD(), n);
const week = { from: day(-6), to: day(0) };

test("older history is asked for only when it is needed", () => {
  const from = new Date(`${day(-30)}T12:00:00`).toISOString();
  assert.equal(historyNeeded({ loadedFrom: null, asOf: day(-90), report: null }), null);
  assert.equal(historyNeeded({ loadedFrom: from, asOf: "", report: null }), null);
  assert.equal(historyNeeded({ loadedFrom: from, asOf: "", report: week }), null);
  assert.deepEqual(historyNeeded({ loadedFrom: from, asOf: day(-2), report: null }), { from: day(-2), to: day(-2) });
  assert.deepEqual(historyNeeded({ loadedFrom: from, asOf: "", report: { from: day(-40), to: day(0) } }), { from: day(-40), to: day(0) });
  assert.deepEqual(historyNeeded({ loadedFrom: from, asOf: "", report: { from: day(-20), to: day(-10) } }), { from: day(-20), to: day(-10) });
});

test("merged history gives a past day its true status, without duplicates", () => {
  const row = (id: string, toStatus: string, n: number): Activity => ({ id, type: "status", taskId: "t", taskTitle: null, fromStatus: null, toStatus, content: null, author: "Ada", ts: new Date(`${day(n)}T12:00:00`).toISOString() });
  const t = { id: "t", status: "COMPLETE", dueDate: `${day(-70)}T12:00:00`, createdAt: `${day(-90)}T12:00:00` } as Task;
  const loaded = [row("new", "COMPLETE", -1)];
  assert.equal(effectiveStatus(t, day(-60), loaded).status, "COMPLETE"); // the old fault
  const all = mergeActivity(loaded, [row("new", "COMPLETE", -1), row("old", "BLOCKED", -80)]);
  assert.deepEqual(all.map((a) => a.id), ["new", "old"]);
  assert.deepEqual(effectiveStatus(t, day(-60), all), { status: "BLOCKED", overdue: true });
});
