// Unit tests for view links. No database needed.
// Run: npx tsx --test tests/unit/links.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { ViewLink, buildQuery, parseQuery } from "../../app/components/links";

test("a link survives the round trip", () => {
  const link: ViewLink = { view: "sheet", team: "R&D / Ops", product: "clx1_a-b", owner: "u1", request: "k9", status: "OVERDUE", asof: "2026-12-16" };
  assert.deepEqual(parseQuery(buildQuery(link)), link);
});

test("empty values are left out", () => {
  assert.equal(buildQuery({ view: "board", team: "", status: undefined }), "?view=board");
  assert.equal(buildQuery({}), "");
});

test("a name can never be used where an id belongs", () => {
  assert.equal(buildQuery({ view: "board", owner: "Ada Obi", manager: "Tunde Bello", request: "SR-120 Refund for Ada" }), "?view=board");
});

test("unknown keys and malformed values are ignored", () => {
  assert.deepEqual(parseQuery("?view=admin&status=DROP&asof=2026-13-45&product=../x&next=https://evil.example&q=salary"), {});
  assert.deepEqual(parseQuery("?view=report&from=2026-12-01&to=nope"), { view: "report", from: "2026-12-01" });
});
