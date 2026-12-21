// Unit tests for the overdue rule shared by every view, the filters, the CSV
// export and the weekly report. No database needed.
// Run: npx tsx --test tests/unit/overdue.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  Activity, StatusKey, Task,
  addDaysYMD, effectiveStatus, existsAsOf, matchesStatus, overdueAt, statusRank, todayYMD,
} from "../../app/components/helpers";

const day = (n: number) => addDaysYMD(todayYMD(), n);
const at = (n: number) => new Date(`${day(n)}T12:00:00`).toISOString();

let seq = 0;
function task(status: StatusKey, due: number | null, extra: Partial<Task> = {}): Task {
  return {
    id: `t${++seq}`, title: "Task", productId: "p", team: "Tech", owner: "Ada", status,
    startDate: null, dueDate: due === null ? null : at(due), serviceRequest: null, blocker: null,
    createdBy: "Ada", createdAt: at(-60), updatedAt: at(-1), ...extra,
  };
}
function move(t: Task, toStatus: StatusKey, n: number, type = "status"): Activity {
  return { id: `a${++seq}`, type, taskId: t.id, taskTitle: null, fromStatus: null, toStatus, content: null, author: "Ada", ts: at(n) };
}

test("blocked and late: stays Blocked and is also overdue", () => {
  assert.deepEqual(effectiveStatus(task("BLOCKED", -1), null, []), { status: "BLOCKED", overdue: true });
});

test("blocked and not late: not overdue, including when due today", () => {
  assert.deepEqual(effectiveStatus(task("BLOCKED", 3), null, []), { status: "BLOCKED", overdue: false });
  assert.equal(effectiveStatus(task("BLOCKED", 0), null, []).overdue, false);
});

test("every other open status keeps its own status when late", () => {
  for (const s of ["NOT_STARTED", "IN_PROGRESS", "IN_REVIEW"] as StatusKey[]) {
    assert.deepEqual(effectiveStatus(task(s, -1), null, []), { status: s, overdue: true });
  }
});

test("complete: never overdue, however old the due date", () => {
  assert.deepEqual(effectiveStatus(task("COMPLETE", -30), null, []), { status: "COMPLETE", overdue: false });
});

test("no due date: never overdue", () => {
  assert.equal(effectiveStatus(task("BLOCKED", null), null, []).overdue, false);
  assert.equal(effectiveStatus(task("IN_PROGRESS", null), day(-5), []).overdue, false);
});

test("As of: uses the status on that day, not today's", () => {
  const t = task("COMPLETE", -12);
  const log = [move(t, "IN_PROGRESS", -40, "created"), move(t, "BLOCKED", -11), move(t, "COMPLETE", -3)];
  assert.deepEqual(effectiveStatus(t, day(-20), log), { status: "IN_PROGRESS", overdue: false });
  assert.deepEqual(effectiveStatus(t, day(-5), log), { status: "BLOCKED", overdue: true });
  assert.deepEqual(effectiveStatus(t, day(-2), log), { status: "COMPLETE", overdue: false });
});

test("As of the due date itself is not late; the next day is", () => {
  const t = task("BLOCKED", -5);
  assert.equal(effectiveStatus(t, day(-5), []).overdue, false);
  assert.equal(effectiveStatus(t, day(-4), []).overdue, true);
});

test("filter: a late blocked task is found under both Blocked and Overdue", () => {
  const e = effectiveStatus(task("BLOCKED", -1), null, []);
  assert.equal(matchesStatus(e, "BLOCKED"), true);
  assert.equal(matchesStatus(e, "OVERDUE"), true);
  assert.equal(matchesStatus(e, "IN_PROGRESS"), false);
  assert.equal(matchesStatus(e, ""), true);
  assert.equal(matchesStatus(effectiveStatus(task("BLOCKED", 2), null, []), "OVERDUE"), false);
});

test("sort by status puts late tasks first", () => {
  const late = effectiveStatus(task("BLOCKED", -1), null, []);
  const onTime = effectiveStatus(task("BLOCKED", 1), null, []);
  assert.ok(statusRank(late) < statusRank(onTime));
});

test("weekly report and board give the same overdue count, today and for a past day", () => {
  const done = task("COMPLETE", -12);
  const tasks = [task("BLOCKED", -1), task("BLOCKED", 4), task("IN_PROGRESS", -9), task("NOT_STARTED", null), done, task("IN_PROGRESS", -8, { createdAt: at(-2) })];
  const log = [move(done, "BLOCKED", -11), move(done, "COMPLETE", -3)];
  const board = (asOf: string | null) =>
    tasks.filter((t) => (!asOf || existsAsOf(t, asOf)) && matchesStatus(effectiveStatus(t, asOf, log), "OVERDUE")).length;
  assert.equal(overdueAt(tasks, todayYMD(), log), board(null));
  assert.equal(board(null), 3);
  assert.equal(overdueAt(tasks, day(-5), log), board(day(-5)));
  assert.equal(board(day(-5)), 2);
});
