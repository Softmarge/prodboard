// Unit tests for app-wide search. No database needed.
// Run: npx tsx --test tests/unit/search.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { Product, StatusKey, Task } from "../../app/components/helpers";
import { searchWork } from "../../app/components/search";

const product = (id: string, name: string, extra: Partial<Product> = {}): Product => ({ id, name, pm: null, type: null, ...extra });
const task = (id: string, title: string, extra: Partial<Task> = {}): Task => ({
  id, title, productId: "p1", team: "Tech", owner: "Kemi Ade", status: "IN_PROGRESS" as StatusKey, startDate: null, dueDate: null,
  serviceRequest: null, blocker: null, createdBy: null, createdAt: "2026-12-01T09:00:00Z", updatedAt: "2026-12-01T09:00:00Z", ...extra,
});
const products = [product("p1", "Rewards app"), product("p2", "Partner portal", { pm: "Tunde Bello" })];
const ids = (x: { id: string }[]) => x.map((y) => y.id);

test("finds tasks and products by name, whatever the case or accents", () => {
  const r = searchWork("REWARDS", [task("a", "Réwards banner", { productId: "p2" }), task("b", "Payroll", { productId: "p2" })], products);
  assert.deepEqual(ids(r.products), ["p1"]);
  assert.deepEqual(ids(r.tasks), ["a"]);
});

test("every word must match, across title, owner, product and request", () => {
  const list = [task("a", "Banner copy", { serviceRequest: "SR-120 Relaunch" }), task("b", "Banner art", { owner: "Ada Obi" })];
  assert.deepEqual(ids(searchWork("banner kemi", list, products).tasks), ["a"]);
  assert.deepEqual(ids(searchWork("sr-120 rewards", list, products).tasks), ["a"]);
  assert.deepEqual(ids(searchWork("banner payroll", list, products).tasks), []);
});

test("title matches come first, then open work before finished work", () => {
  const list = [task("owner", "Payroll", { owner: "Banner Lee" }), task("done", "Banner one", { status: "COMPLETE" }), task("open", "Banner two"), task("mid", "New banner")];
  assert.deepEqual(ids(searchWork("banner", list, []).tasks), ["open", "done", "mid", "owner"]);
});

test("the start of a word beats the middle of one", () => {
  const list = [task("in", "Statement template", { updatedAt: "2026-12-20T09:00:00Z" }), task("start", "Late sign-off")];
  assert.deepEqual(ids(searchWork("late kemi", list, []).tasks), ["start", "in"]);
});

test("nothing for an empty search, and totals when results are cut", () => {
  assert.equal(searchWork("   ", [task("a", "x")], products).taskTotal, 0);
  const many = Array.from({ length: 30 }, (_, i) => task(`t${i}`, `Report ${i}`));
  const r = searchWork("report", many, []);
  assert.equal(r.tasks.length, 12);
  assert.equal(r.taskTotal, 30);
});

test("only what was passed in can be found", () => {
  assert.deepEqual(ids(searchWork("secret", [task("a", "Public")], products).tasks), []);
});
