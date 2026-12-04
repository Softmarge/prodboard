// Unit tests for the Phase 1 security rules that need no database:
// team-scoped write rights and session revocation.
// Run: npx tsx --test tests/unit/security-phase1.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildScope, inScope, withDescendants } from "../../lib/policyCore";
import { sessionCurrent } from "../../lib/sessionCore";

// Org shape: Tech > (Engineering > Mobile), Tech > AI; Legal on its own.
const teams = [
  { id: "tech", parentTeamId: null },
  { id: "eng", parentTeamId: "tech" },
  { id: "mobile", parentTeamId: "eng" },
  { id: "ai", parentTeamId: "tech" },
  { id: "legal", parentTeamId: null },
];

test("admin may change work in every team, including work with no team", () => {
  const s = buildScope({ admin: true, memberTeamIds: [], ledTeamIds: [], teams });
  assert.equal(inScope(s, "legal"), true);
  assert.equal(inScope(s, null), true);
});

test("member may change only their own teams' work", () => {
  const s = buildScope({ admin: false, memberTeamIds: ["eng"], ledTeamIds: [], teams });
  assert.equal(inScope(s, "eng"), true);
  assert.equal(inScope(s, "mobile"), false, "membership does not reach sub-teams");
  assert.equal(inScope(s, "tech"), false, "or parent teams");
  assert.equal(inScope(s, "legal"), false, "or sibling teams");
});

test("lead covers their team and every level below it", () => {
  const s = buildScope({ admin: false, memberTeamIds: ["tech"], ledTeamIds: ["tech"], teams });
  for (const id of ["tech", "eng", "mobile", "ai"]) assert.equal(inScope(s, id), true, id);
  assert.equal(inScope(s, "legal"), false);
});

test("work with no team is admin-only", () => {
  const s = buildScope({ admin: false, memberTeamIds: ["eng"], ledTeamIds: ["eng"], teams });
  assert.equal(inScope(s, null), false);
  assert.equal(inScope(s, undefined), false);
  assert.equal(inScope(s, ""), false);
});

test("someone with no active team can change nothing", () => {
  const s = buildScope({ admin: false, memberTeamIds: [], ledTeamIds: [], teams });
  assert.equal(inScope(s, "eng"), false);
});

test("descendant walk survives a cycle in bad data", () => {
  const cyc = [{ id: "a", parentTeamId: "b" }, { id: "b", parentTeamId: "a" }];
  assert.deepEqual([...withDescendants(["a"], cyc)].sort(), ["a", "b"]);
});

test("session must carry the account's current version", () => {
  assert.equal(sessionCurrent(0, 0), true);
  assert.equal(sessionCurrent(2, 2), true);
  assert.equal(sessionCurrent(0, 1), false, "revoked by sign-out-everywhere, reset or lock");
  assert.equal(sessionCurrent(undefined, 0), false, "tokens from before this release are refused once");
});
