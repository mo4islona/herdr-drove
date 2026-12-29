import { beforeEach, describe, expect, it } from "vitest";
import { host, resetHost, setAgent } from "herdr";
import { resolve, splitPlan } from "../review/run.js";
import { parsePlan, uncovered } from "../review/plan.js";
import { drove } from "./fake/drove.js";

beforeEach(resetHost);

const PLAN = `# Payouts v2

## Goal

Pay sellers every day.

## Acceptance criteria

- [A1] \`npm test\` passes on main.
- [A2] A daily payout job runs in staging.

## Tasks

### 1. Add the payout table

Effort: standard
After: none
Covers: A1

Add a \`payouts\` table with a migration.

Done when:
- The migration creates the table.
- A test inserts a row.

### 2. Add the daily job

Effort: deep
After: 1
Waits for: none

Run the job once a day.

Done when:
- The job pays each open balance.
`;

describe("a plan in the exact format", () => {
  it("keeps its tasks, criteria and dependencies as written", () => {
    expect(parsePlan(PLAN)).toEqual({
      goal: "Pay sellers every day.",
      acceptance: [{ id: "A1", text: "`npm test` passes on main." }, { id: "A2", text: "A daily payout job runs in staging." }],
      tasks: [
        { n: 1, title: "Add the payout table", body: "Add a `payouts` table with a migration.", effort: "standard", after: null, waitsFor: [], criteria: ["The migration creates the table.", "A test inserts a row."], meets: ["A1"] },
        { n: 2, title: "Add the daily job", body: "Run the job once a day.", effort: "deep", after: 1, waitsFor: [], criteria: ["The job pays each open balance."], meets: [] },
      ],
    });
  });

  it("shows a criterion that no task covers, and fails on an unknown one", () => {
    expect(uncovered(parsePlan(PLAN))).toEqual([{ id: "A2", text: "A daily payout job runs in staging." }]);
    expect(() => parsePlan(PLAN.replace("Covers: A1", "Covers: A9"))).toThrow("task 1 covers A9");
  });

  it("is free text without a Tasks section", () => {
    expect(parsePlan("# Plan\n\nDo the payouts.\n\n### 1. Not a task list")).toBeNull();
  });

  it("names the error when the plan is meant to be exact", () => {
    const noDone = PLAN.replace("Done when:\n- The job pays each open balance.\n", "");
    expect(() => parsePlan(noDone)).toThrow('Task 2: it has no "Done when:" list.');
    expect(() => parsePlan(PLAN.replace("Effort: deep", "Effort: huge"))).toThrow("Task 2");
    expect(() => parsePlan(PLAN.replace("After: 1", "After: 2"))).toThrow("earlier tasks");
    expect(() => parsePlan(PLAN.replace("### 2.", "### 3."))).toThrow("in order");
    expect(() => parsePlan(PLAN.replace(/## Acceptance criteria[\s\S]*?## Tasks/, "## Tasks"))).toThrow("Acceptance criteria");
  });

  it("goes to the drove without the orchestrator", async () => {
    const out = await splitPlan("plan.md", "/code", undefined, undefined, PLAN);
    expect(out).toMatchObject({ exact: true, tasks: [{ title: "Add the payout table" }, { title: "Add the daily job" }] });
    expect(host.execs.filter((e) => e.program === "claude")).toEqual([]);
  });
});

describe("a plan in free text", () => {
  it("gets its criteria from the orchestrator", async () => {
    host.answers = [{ goal: "G", acceptance: ["It works."], tasks: [{ title: "A", criteria: ["A test passes.", ""] }] }];
    const out = await splitPlan("plan.md", "/code", undefined, undefined, "Do A.");
    expect(out).toMatchObject({ exact: false, goal: "G", acceptance: [{ id: "A1", text: "It works." }], tasks: [{ criteria: ["A test passes."] }] });
  });
});

describe("the checks of a task", () => {
  it("go to the author and to the reviewer", async () => {
    const d = drove([{ body: "Add the table.", criteria: ["A test inserts a row."] }]);
    await d.schedule();
    expect(d.task().outbox.text).toContain("- A test inserts a row.");

    d.set({ state: "active", step: "write", outbox: null, wait: { terminal: "author", file: d.file("write.json"), turn: 0, since: 0 } });
    d.write("write.json", { pr: 7, branch: "b" });
    setAgent("author", { status: "done", turn: 1 });
    await d.tick();
    const review = d.task().outbox.text;
    expect(review).toContain("The task of this PR: **Task 1**\n\nAdd the table.");
    expect(review).toContain("- A test inserts a row.");
    expect(review).toContain("Not done:");
  });
});

describe("the acceptance check", () => {
  const ACCEPTANCE = [{ id: "A1", text: "It works." }, { id: "A2", text: "It is fast." }];
  const mergedAll = (d) => d.set({ state: "approved", step: null, pr: 7, branch: "b", verified: true, merged: Date.now() });

  async function checked(criteria) {
    const d = drove([{}], { acceptance: ACCEPTANCE, goal: "G" });
    mergedAll(d);
    await d.schedule();
    const check = d.task(2);
    expect(check).toMatchObject({ accept: true, state: "active", step: "write" });
    expect(check.outbox.text).toContain("- A1: It works.");

    d.set({ outbox: null, wait: { terminal: "author", file: d.file("write.json", 2), turn: 0, since: 0 } }, 2);
    d.write("write.json", { criteria }, 2);
    setAgent("author", { status: "done", turn: 1 });
    await d.tick(2);
    return d;
  }

  it("runs after the last task, and the drove ends when each criterion holds", async () => {
    const d = await checked([{ id: "A1", met: true, evidence: "e" }, { id: "A2", met: true, evidence: "e" }]);
    expect(d.task(2)).toMatchObject({ state: "approved", merged: expect.any(Number) });

    await d.schedule();
    expect(d.task(3)).toMatchObject({ clean: true });
    await d.cleanUp();
    expect(d.now().status).toBe("done");
  });

  it("asks the person when a criterion does not hold or has no answer", async () => {
    const d = await checked([{ id: "A1", met: true, evidence: "e" }]);
    expect(d.task(2)).toMatchObject({ state: "needs", needs: { reason: "accept", gaps: [{ id: "A2", evidence: "No answer for this criterion." }] } });
    expect(d.task(2).needs.report).toContain("**A2** It is fast.");
  });

  it("adds a task for the gaps, then checks again after its merge", async () => {
    const d = await checked([{ id: "A1", met: true, evidence: "e" }, { id: "A2", met: false, evidence: "It takes 9 s." }]);
    await resolve(d.now(), d.task(2), "gaps");

    expect(d.task(3)).toMatchObject({ title: "Close the gaps of the plan", criteria: ["It is fast."], state: "queued" });
    expect(d.task(3).body).toContain("It takes 9 s.");
    expect(d.task(2)).toMatchObject({ state: "skipped", gapsTask: 3 });

    await d.schedule();
    expect(d.task(3).state).toBe("active");

    d.set({ state: "approved", step: null, pr: 9, branch: "g", verified: true, merged: Date.now() }, 3);
    await d.schedule();
    expect(d.task(4)).toMatchObject({ accept: true, state: "active" });
  });

  it("is not in a drove without criteria", async () => {
    const d = drove([{}]);
    mergedAll(d);
    await d.schedule();
    expect(d.task(2)).toMatchObject({ clean: true });
  });
});
