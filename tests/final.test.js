import { beforeEach, expect, it } from "vitest";
import { host, resetHost } from "herdr";
import { drove, finding } from "./fake/drove.js";
import { phaseTimes, deferredReport } from "../review/panel.js";
import { tickTask } from "../review/run.js";

beforeEach(resetHost);
const mode = { checkEvery: "final", verifyLimit: 1 };

it("runs a single checkpoint after the last merge", async () => {
  const d = drove([{}, {}], mode);
  d.set({ state: "approved", merged: 1 });
  await d.schedule();
  expect(d.now().tasks).toHaveLength(2);
  d.set({ state: "approved", merged: 2 }, 2);
  await d.schedule();
  await d.schedule();
  expect(d.now().tasks).toHaveLength(3);
  expect(d.task(3)).toMatchObject({ checkpoint: true, covers: [1, 2] });
});

it("limits verification including conflicts even for concurrent ticks", async () => {
  const d = drove([{}, {}], mode);
  for (const n of [1, 2]) d.set({ state: "active", step: "verify-wait", pr: n, branch: "b", syncs: n-1 }, n);
  const old = d.now();
  await Promise.all([tickTask(old, 1), tickTask(old, 2)]);
  expect(d.task().outbox.text).toContain("only missing affected tests");
  expect(d.task(2).step).toBe("verify-wait");
});

it.each([true, false])("records minor issues in round two, mixed with bugs: %s", async (bug) => {
  const d = drove([{ effort: "deep" }], mode);
  d.set({ state: "active", step: "decide", pr: 7, round: 2, maxRounds: 4, branch: "b" });
  const findings = [finding("F1", "comment"), ...(bug ? [finding("F2")] : [])];
  d.write("r2.json", { findings });
  host.programs.claude = () => ({ code: 0, stdout: JSON.stringify({ verdict: "fix", blocking: findings.map(f => f.id), disputed: ["F1"] }) });
  await d.tick();
  expect(deferredReport(d.now())).toEqual(["PR #7 · R2 · F1 · comment · a.ts:1 — Finding F1"]);
  expect(d.task().step).toBe(bug ? "fix" : "verify-wait");
  if (bug) {
    expect(d.task().sent[2]).toEqual(["F2"]);
    expect(d.task().outbox.text).toContain("this round's edits");
  }
});

it("separates prompt delivery delays from work", () => {
  const task = { started: 1, phases: [{ step: "write", at: 2 }, { step: "review", at: 14 }, { step: "fix", at: 19 }, { step: "verify", at: 25 }],
    history: [{ kind: "write", at: 8 }, { kind: "review", at: 16 }, { kind: "fix", at: 21 }] };
  expect(phaseTimes(task, 30)).toEqual({ write: 6, review: 2, fix: 2, tests: 5, wait: 14 });
});

it("does not bypass an open bug with an inconsistent approval", async () => {
  const d = drove([{ effort: "deep" }], mode);
  d.set({ state: "active", step: "decide", pr: 7, round: 2, maxRounds: 4, branch: "b" });
  d.write("r2.json", { findings: [finding("F1"), { ...finding("F2", "complexity"), impact: "low" }] });
  host.programs.claude = () => ({ code: 0, stdout: JSON.stringify({ verdict: "approve", blocking: [] }) });
  await d.tick();
  expect(d.task().sent[2]).toEqual(["F1"]);
  expect(d.task().deferred.map(f => f.id)).toEqual(["F2"]);
});

it("respects a checkpoint already running when the mode changes", async () => {
  const d = drove([{}, {}], mode);
  d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
  d.set({ state: "active", step: "write", checkpoint: true }, 2);
  await d.tick();
  expect(d.task().step).toBe("verify-wait");
});

it("allows only light verification alongside an old periodic run", async () => {
  const d = drove([{}, {}], mode);
  d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
  d.set({ state: "active", step: "write", checkpoint: true, periodic: true }, 2);
  await d.tick();
  expect(d.task().outbox.text).toContain("Do not start a heavy run");
});
