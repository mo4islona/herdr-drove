import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addAgent, closeAgent, execsOf, host, resetHost, sentTo, setAgent } from "herdr";
import { draftOf, failTask, planTitle, resolve, runSplit, saveDraft, dropDraft, splitPlan } from "../review/run.js";
import { drove, finding } from "./fake/drove.js";

const failed = (stderr) => ({ code: 1, stdout: "", stderr });
const ghCalls = () => execsOf("gh").map((e) => e.args.slice(0, 2).join(" "));

beforeEach(resetHost);
afterEach(() => { vi.useRealTimers(); });

describe("the plan", () => {
  it("takes its title from the first heading, else from the file name", () => {
    expect(planTitle("Intro\n## Payouts v2\n# Other", "x.md")).toBe("Payouts v2");
    expect(planTitle("No heading", "/plans/payouts-v2_final.md")).toBe("payouts v2 final");
    expect(planTitle(null, null)).toBeNull();
  });

  it("becomes tasks, and a wrong effort or dependency gets a safe value", async () => {
    host.files.set("/code/plan.md", "# Plan");
    const tasks = [{ title: "A", effort: "huge", after: 1 }, { title: "B", body: "b", effort: "deep", after: 1 }, { title: "C", after: 3 }];
    host.answers = [`Here it is:\n\`\`\`json\n${JSON.stringify({ tasks })}\n\`\`\``];

    expect((await splitPlan("plan.md", "/code")).tasks).toEqual([
      { n: 1, title: "A", body: "", effort: "standard", after: null, waitsFor: [], criteria: [] },
      { n: 2, title: "B", body: "b", effort: "deep", after: 1, waitsFor: [], criteria: [] },
      { n: 3, title: "C", body: "", effort: "standard", after: null, waitsFor: [], criteria: [] },
    ]);
  });

  it("fails with no plan file, or with no JSON in the answer", async () => {
    await expect(splitPlan("plan.md", "/code")).rejects.toThrow("No plan at plan.md");
    host.answers = ["I cannot do this."];
    await expect(splitPlan("plan.md", "/code", undefined, undefined, "# Pasted")).rejects.toThrow("no JSON");
  });
});

describe("a draft", () => {
  beforeEach(() => saveDraft("tab1", { plan: "plan.md", planBody: "# Plan", source: { cwd: "/code" } }));

  it("is ready after the split", async () => {
    host.answers = [{ tasks: [{ title: "A" }] }];
    await runSplit("tab1");
    expect(draftOf("tab1")).toMatchObject({ status: "ready", tasks: [{ n: 1, title: "A" }] });
    expect(host.notices).toHaveLength(1);
  });

  it("keeps the error when the plan has no tasks", async () => {
    host.answers = [{ tasks: [] }];
    await runSplit("tab1");
    expect(draftOf("tab1")).toMatchObject({ status: "error", error: expect.stringContaining("no tasks") });
  });

  it("stays closed when the person drops it during the split", async () => {
    host.programs.claude = () => {
      dropDraft("tab1");
      return { code: 0, stdout: '{"tasks":[{"title":"A"}]}', stderr: "" };
    };
    await runSplit("tab1");
    expect(draftOf("tab1")).toBeNull();
    expect(host.notices).toEqual([]);
  });
});

it("takes one task from the plan to a merged pull request", async () => {
  const d = drove([{}]);

  await d.schedule();
  expect(d.task()).toMatchObject({ state: "active", step: "write" });
  await d.tick();
  expect(sentTo("author")[0]).toContain("**Task 1**");
  expect(d.task().wait.file).toBe(d.file("write.json"));

  d.write("write.json", { pr: 131, branch: "limits" });
  await d.tick();
  const { reviewer } = d.task();
  expect(d.task()).toMatchObject({ step: "review", round: 1, pr: 131 });
  await d.tick();
  expect(sentTo(reviewer)[0]).toContain("131");

  d.write("r1.json", { findings: [finding("F1"), finding("F2", "nit")] });
  await d.tick();
  host.answers = [{ verdict: "fix", blocking: ["F1"], summary: "F1 is real." }];
  await d.tick();
  expect(d.task()).toMatchObject({ step: "fix", sent: { 1: ["F1", "F2"] } });
  await d.tick();

  d.write("r1-reply.json", { findings: [{ id: "F1", action: "fixed" }, { id: "F2", action: "rejected" }] });
  await d.tick();
  expect(d.task()).toMatchObject({ step: "review", round: 2, reviewer });
  await d.tick();

  d.write("r2.json", { findings: [finding("F1", "bug", "fixed"), finding("F2", "nit", "accepted")] });
  await d.tick();
  host.answers = [{ verdict: "approve", blocking: [], summary: "All fixed." }];
  await d.tick();
  expect(d.task().step).toBe("verify-wait");
  await d.tick();
  await d.tick();

  d.write("verify.json", { passed: true, summary: "212 passed" });
  await d.tick();
  expect(d.task()).toMatchObject({ state: "approved", verified: true });
  expect(d.task().merged).toBeUndefined();

  await d.schedule();
  expect(d.task().merged).toEqual(expect.any(Number));
  await d.cleanUp();
  expect(d.now().status).toBe("done");
  expect(ghCalls()).toEqual(["pr ready", "pr view", "pr merge"]);
  expect(d.task().history.map((h) => h.kind))
    .toEqual(["write", "review", "decision", "fix", "review", "decision", "approved", "tests", "merged"]);

  const typed = [...sentTo("author"), ...sentTo(reviewer)];
  expect(typed.filter((text) => /\{\{\w+\}\}/.test(text))).toEqual([]);
});

describe("the decision after a review", () => {
  const RULING = (id, ruling) => ({ rulings: [{ id, ruling, reason: "Reason." }] });

  // A task whose review of `round` is ready, with the author's answer to the round before.
  function reviewed({ findings, reply = [], ...patch }) {
    const d = drove([{}]);
    d.set({ state: "active", step: "decide", pr: 131, branch: "limits", round: 2, reviewer: "author", ...patch });
    d.write(`r${d.task().round}.json`, { findings });
    d.write(`r${d.task().round - 1}-reply.json`, { findings: reply });
    return d;
  }

  const disputed = (patch) => reviewed({
    findings: [finding("F1", "bug", "kept")], reply: [{ id: "F1", action: "rejected" }], ...patch,
  });

  it("asks the person when the review file is broken", async () => {
    const d = reviewed({ findings: [] });
    host.files.set(d.file("r2.json"), "{");
    await d.tick();
    expect(d.task()).toMatchObject({ state: "needs", needs: { reason: "stalled" } });
  });

  it("gives minor findings one fix with no new review", async () => {
    const d = reviewed({ findings: [finding("F1", "reuse")], effort: "deep" });
    host.answers = [{ verdict: "fix", blocking: ["F1"] }];
    await d.tick();
    expect(d.task()).toMatchObject({ step: "fix", lastFix: true });

    await d.tick();
    d.write("r2-reply.json", { findings: [{ id: "F1", action: "fixed" }] });
    await d.tick();
    expect(d.task()).toMatchObject({ step: "verify-wait", round: 2 });
  });

  it("approves when the arbiter rules for the author", async () => {
    const d = disputed();
    host.answers = [{ verdict: "fix", blocking: ["F1"] }, RULING("F1", "author")];
    await d.tick();
    expect(d.task()).toMatchObject({ step: "verify-wait", arbitrations: 1 });
  });

  it("gives one more round when the arbiter rules for the reviewer at the round limit", async () => {
    const d = disputed({ round: 3 });
    host.answers = [{ verdict: "fix", blocking: ["F1"] }, RULING("F1", "reviewer")];
    await d.tick();
    expect(d.task()).toMatchObject({ step: "fix", maxRounds: 4, sent: { 3: ["F1"] } });
  });

  it.each([
    ["leaves it to a person", RULING("F1", "human")],
    ["gives no ruling", { rulings: [] }],
    ["fails", "no JSON here"],
  ])("asks the person when the arbiter %s", async (_name, answer) => {
    const d = disputed();
    host.answers = [{ verdict: "fix", blocking: ["F1"] }, answer];
    await d.tick();
    expect(d.task()).toMatchObject({ state: "needs", needs: { reason: "dispute", findings: ["F1"] } });
    expect(host.notices[0].title).toBe("Drove: task 1 needs you");
  });

  it("asks the person after two arbitrations", async () => {
    const d = disputed({ arbitrations: 2 });
    host.answers = [{ verdict: "fix", blocking: ["F1"] }];
    await d.tick();
    expect(d.task().needs).toMatchObject({ reason: "dispute", summary: expect.stringContaining("twice") });
  });

  it("sends blocking findings to the arbiter at the round limit", async () => {
    const d = reviewed({ findings: [finding("F1")], round: 3 });
    host.answers = [{ verdict: "fix", blocking: ["F1"] }, RULING("F1", "human")];
    await d.tick();
    expect(d.task().needs.reason).toBe("limit");
  });

  it("does not arbitrate a rejected finding that does not block", async () => {
    const d = reviewed({ findings: [finding("F1", "nit", "kept")], reply: [{ id: "F1", action: "rejected" }] });
    host.answers = [{ verdict: "approve", blocking: [] }];
    await d.tick();
    expect(d.task().step).toBe("verify-wait");
  });
});

describe("an agent that does not go on", () => {
  function waiting(patch = {}) {
    const d = drove([{}]);
    const wait = { terminal: "author", file: d.file("write.json"), turn: 0, since: Date.now() - 60000 };
    d.set({ state: "active", step: "write", wait, ...patch });
    return d;
  }

  const screen = (stdout) => { host.programs.hc = ([command]) => (command === "read" ? { code: 0, stdout, stderr: "" } : undefined); };

  it("is left alone while it works", async () => {
    const d = waiting();
    setAgent("author", { status: "working", turn: 1 });
    await d.tick();
    expect(d.task().state).toBe("active");
  });

  it("needs the person when it stopped and wrote no file", async () => {
    const d = waiting();
    setAgent("author", { status: "idle", turn: 1 });
    await d.tick();
    expect(d.task().needs).toMatchObject({ reason: "stalled", summary: expect.stringContaining("write.json") });
  });

  it("gets a grace time after its prompt", async () => {
    const d = waiting();
    d.task().wait.since = Date.now();
    setAgent("author", { status: "idle", turn: 1 });
    await d.tick();
    expect(d.task().state).toBe("active");
  });

  it("is left alone while its background shell runs", async () => {
    const d = waiting();
    setAgent("author", { status: "idle", turn: 1 });
    screen("bypass permissions on · 1 shell");
    await d.tick();
    expect(d.task().state).toBe("active");
  });

  it("needs the person when only its turn summary names shell commands", async () => {
    const d = waiting();
    setAgent("author", { status: "done", turn: 1 });
    screen("Searched for 2 patterns, ran 5 shell commands · 1 failed\nTask 59 is not done.\nauto mode on (shift+tab to cycle)");
    await d.tick();
    expect(d.task().needs).toMatchObject({ reason: "stalled" });
  });

  describe("when it stops with no file, the orchestrator", () => {
    // Tasks 1 and 2 are open; task 3 stopped in its write step.
    function stopped(answer, patch = {}) {
      const d = drove([{}, {}, {}]);
      const wait = { terminal: "author", file: d.file("write.json", 3), turn: 0, since: Date.now() - 60000 };
      d.set({ state: "active", step: "write", slot: 1, wait, ...patch }, 3);
      setAgent("author", { status: "done", turn: 1 });
      screen("Task 3 is not done: task 2 is not in main yet.");
      const prompts = [];
      host.programs.claude = (args) => {
        prompts.push(args[args.indexOf("-p") + 1]);
        return { code: 0, stdout: typeof answer === "string" ? answer : JSON.stringify(answer), stderr: "" };
      };
      return { d, prompts };
    }

    it("reads the agent's last message and the open tasks", async () => {
      const { d, prompts } = stopped({ action: "person", summary: "It asks a question." });
      await d.tick(3);
      expect(prompts[0]).toContain("Task 3 is not done: task 2 is not in main yet.");
      expect(prompts[0]).toContain("2: Task 2 [queued]");
    });

    it("puts a task that needs other tasks back in the queue, with those waits", async () => {
      const { d } = stopped({ action: "wait", waitsFor: [2, 3, 9], summary: "It needs task 2." });
      await d.tick(3);
      expect(d.task(3)).toMatchObject({ state: "queued", step: null, wait: null, slot: null, waitsFor: [2] });
      expect(d.task(3).history.at(-1)).toMatchObject({ kind: "steer", text: "It needs task 2." });
    });

    it("can make a task wait for all other tasks", async () => {
      const { d } = stopped({ action: "wait", waitsFor: "all", summary: "It needs all tasks." });
      await d.tick(3);
      expect(d.task(3)).toMatchObject({ state: "queued", after: "all" });
    });

    it("asks the person when the waits name no open task", async () => {
      const { d } = stopped({ action: "wait", waitsFor: [3, 9], summary: "It needs task 9." });
      await d.tick(3);
      expect(d.task(3).needs).toMatchObject({ reason: "stalled", summary: "It needs task 9." });
    });

    it("sends the same prompt again when the agent stopped for no reason", async () => {
      const { d } = stopped({ action: "again", summary: "It ended its turn too early." });
      await d.tick(3);
      expect(d.task(3)).toMatchObject({ state: "active", step: "write" });
      expect(d.task(3).triaged).toEqual({ "write:0": 1 });
    });

    it("gives the person a report for a question that only they can answer", async () => {
      const { d } = stopped({ action: "person", summary: "It asks which commit to use.", report: "**Status:** It asks." });
      await d.tick(3);
      expect(d.task(3).needs).toMatchObject({ reason: "stalled", summary: "It asks which commit to use.", report: "**Status:** It asks." });
    });

    it("hands the step to the person after two automatic choices", async () => {
      const { d, prompts } = stopped({ action: "again", summary: "Again." }, { triaged: { "write:0": 2 } });
      await d.tick(3);
      expect(prompts).toHaveLength(0);
      expect(d.task(3).needs).toMatchObject({ reason: "stalled", summary: expect.stringContaining("write.json") });
    });

    it("does not let a task with a PR wait in the queue", async () => {
      const { d } = stopped({ action: "wait", waitsFor: [2], summary: "It needs task 2." }, { step: "fix", round: 2, pr: 7 });
      await d.tick(3);
      expect(d.task(3)).toMatchObject({ state: "needs", step: "fix" });
    });
  });

  it("is left alone at a permission prompt, but a refusal needs the person", async () => {
    const d = waiting({ step: "review", round: 1 });
    setAgent("author", { status: "blocked" });
    screen("Allow this command?");
    await d.tick();
    expect(d.task().state).toBe("active");

    screen("This content can't be shown");
    await d.tick();
    expect(d.task().needs).toMatchObject({ reason: "reviewer", summary: expect.stringContaining("safety filter") });
  });

  it("needs the person when it closed", async () => {
    const d = waiting();
    closeAgent("author");
    await d.tick();
    expect(d.task().needs.reason).toBe("closed");
  });

  it("does not move a paused drove", async () => {
    const d = waiting();
    closeAgent("author");
    d.now().status = "paused";
    await d.tick();
    expect(d.task().state).toBe("active");
  });

  it("gets its prompt at an empty prompt while a background shell runs", async () => {
    const d = waiting({ wait: null, outbox: { terminal: "author", text: "text", file: "/f" } });
    setAgent("author", { status: "working", turn: 0 });
    screen("❯\n  ⏵⏵ auto mode on · PR #186 · 1 shell · ↓ to manage");
    await d.tick();
    expect(sentTo("author")).not.toEqual([]);
    expect(d.task().wait).toMatchObject({ file: "/f", turn: 0 });
  });

  it("does not get its prompt in a turn with a background shell", async () => {
    const d = waiting({ wait: null, outbox: { terminal: "author", text: "text", file: "/f" } });
    setAgent("author", { status: "working", turn: 0 });
    screen("❯\n  ⏵⏵ auto mode on · PR #194 · 1 shell · esc to interrupt · ↓ to manage");
    await d.tick();
    expect(sentTo("author")).toEqual([]);
    expect(d.task().outbox).not.toBeNull();
  });

  it("tells the person once about a trust prompt", async () => {
    const d = waiting({ wait: null, outbox: { terminal: "author", text: "text", file: "/f" } });
    setAgent("author", { status: "blocked" });
    screen("Trust this\nfolder?");
    await d.tick();
    await d.tick();
    expect(host.notices).toHaveLength(1);
    expect(sentTo("author")).toEqual([]);
  });

  it("keeps the other tasks when one step fails", () => {
    const d = drove([{}, {}]);
    failTask(d.now(), 1, "boom");
    expect(d.task(1).needs.summary).toBe("A step failed: boom");
    expect(d.task(2).state).toBe("queued");
  });
});

describe("the schedule", () => {
  const free = (k) => ({ k, author: `slot${k}`, tab: `tab${k}`, cwd: "/w", worktree: `/w${k}`, v: 2 });

  // Two slots that are open already, so no test needs a worktree.
  function parallel(tasks, options) {
    const d = drove(tasks, { parallel: 2, ...options });
    addAgent("slot2");
    d.now().slots.push(free(2));
    return d;
  }

  const states = (d) => d.now().tasks.map((t) => t.state);

  it("starts tasks up to the limit, each in its own slot", async () => {
    const d = parallel([{}, {}, {}]);
    await d.schedule();
    expect(states(d)).toEqual(["active", "active", "queued"]);
    expect([d.task(1).slot, d.task(2).slot]).toEqual([1, 2]);
  });

  it("holds a task until its dependency is merged", async () => {
    const d = parallel([{ state: "active" }, { after: 1 }, {}]);
    d.set({ state: "active", step: "write" });
    await d.schedule();
    expect(states(d)).toEqual(["active", "queued", "active"]);

    d.set({ state: "approved", pr: 131 });
    d.set({ state: "skipped" }, 3);
    await d.schedule();
    expect(d.task(1).merged).toEqual(expect.any(Number));
    expect(d.task(2)).toMatchObject({ state: "active", base: "main" });
  });

  it("starts from the remote base with merge on, and from the dependency's branch with merge off", async () => {
    host.programs.git = () => ({ code: 0, stdout: "origin\n", stderr: "" });
    const on = drove([{}]);
    await on.schedule();
    expect(on.task().outbox.text).toContain("`origin/main`");

    resetHost();
    const off = drove([{}, { after: 1 }], { merge: null });
    off.set({ state: "approved", branch: "limits", pr: 131 });
    await off.schedule();
    expect(off.task(2).base).toBe("limits");
    expect(ghCalls()).toEqual([]);
  });

  it("gives a used author a new session before the next task", async () => {
    const d = drove([{}, {}]);
    d.set({ state: "skipped", started: 1, slot: 1 });
    await d.schedule();
    await d.tick(2);
    expect(sentTo("author")).toEqual(["/clear", expect.stringContaining("**Task 2**")]);
  });

  it("gives a clean-up task the open findings that no author answered", async () => {
    const d = drove([{}, { collect: "reuse", after: "all" }]);
    d.set({ state: "approved", merged: 1, pr: 131, round: 1 });
    d.write("r1.json", { findings: [finding("F1", "reuse"), finding("F2", "reuse"), finding("F3", "nit"), finding("F4", "reuse", "fixed")] });
    d.write("r1-reply.json", { findings: [{ id: "F2", action: "rejected" }] });
    await d.schedule();
    expect(d.task(2).body).toContain("F1: Finding F1");
    expect(d.task(2).body).not.toMatch(/F2|F3|F4/);
  });

  it("skips a clean-up task with nothing to do", async () => {
    const d = drove([{}, { collect: "reuse", after: "all" }]);
    d.set({ state: "approved", merged: 1, pr: 131, round: 1 });
    await d.schedule();
    expect(d.task(2).state).toBe("skipped");
  });
});

describe("the merge", () => {
  function approved(gh, patch = {}) {
    const d = drove([{}]);
    d.set({ state: "approved", verified: true, pr: 131, branch: "limits", ...patch });
    host.programs.gh = ([, command]) => gh[command];
    return d;
  }
  const view = (info) => ({ code: 0, stdout: JSON.stringify(info), stderr: "" });

  it("does not merge a PR twice", async () => {
    const d = approved({ view: view({ state: "MERGED" }) });
    await d.schedule();
    expect(ghCalls()).toEqual(["pr view"]);
    await d.cleanUp();
    expect(d.now().status).toBe("done");
  });

  it("leaves a merged PR alone while other tasks run", async () => {
    const d = drove([{}, {}]);
    d.set({ state: "approved", pr: 131, merged: 1 });
    d.set({ state: "active" }, 2);
    await d.schedule();
    expect(ghCalls()).toEqual([]);
  });

  it("holds the dependent task when the merge fails", async () => {
    const d = drove([{}, { after: 1 }], { parallel: 2 });
    d.set({ state: "approved", pr: 131 });
    host.programs.gh = ([, command]) => (command === "merge" ? failed("review required") : undefined);
    await d.schedule();
    expect(d.task(2).state).toBe("queued");
  });

  it("moves a PR to the base branch first", async () => {
    const d = approved({ view: view({ state: "OPEN", baseRefName: "other" }) });
    await d.schedule();
    expect(ghCalls()).toEqual(["pr view", "pr edit", "pr merge"]);
  });

  it("sends a conflict to the author, and to the person after two tries", async () => {
    const gh = { view: view({ state: "OPEN", baseRefName: "main", mergeable: "CONFLICTING" }), merge: failed("not mergeable") };
    const d = approved(gh);
    await d.schedule();
    expect(d.task()).toMatchObject({ state: "active", step: "verify-wait", syncs: 1, verified: false });
    await d.tick();
    expect(d.task().outbox.text).toContain("merge conflict");

    d.set({ state: "approved", syncs: 2, outbox: null });
    await d.schedule();
    expect(d.task().needs.reason).toBe("merge");
  });

  it("asks the person when gh fails for another reason", async () => {
    const d = approved({ view: view({ state: "OPEN", baseRefName: "main" }), merge: failed("review required") });
    await d.schedule();
    expect(d.task().needs).toMatchObject({ reason: "merge", summary: expect.stringContaining("review required") });
    expect(d.now().status).toBe("running");
  });

  it("does not merge when the full tests fail", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "verify", pr: 131, wait: { terminal: "author", file: d.file("verify.json"), turn: 0, since: 0 } });
    d.write("verify.json", { passed: false, summary: "3 failed" });
    await d.tick();
    expect(d.task().needs).toMatchObject({ reason: "tests", summary: expect.stringContaining("3 failed") });
    expect(ghCalls()).toEqual([]);
  });
});

describe("the person's answer", () => {
  function needs(patch = {}) {
    const d = drove([{}]);
    d.set({
      state: "needs", step: "decide", pr: 131, branch: "limits", round: 3, reviewer: "author",
      needs: { reason: "dispute", findings: ["F1"] }, decision: { blocking: ["F1"] }, ...patch,
    });
    d.write("r3.json", { findings: [finding("F1"), finding("F2")] });
    return d;
  }
  const answer = (d, action, note) => resolve(d.now(), d.task(), action, note);

  it.each([
    ["skip", { state: "skipped" }],
    ["merge", { state: "approved" }],
    ["merged", { state: "approved", merged: expect.any(Number) }],
    ["leave", { state: "approved", mergeLeft: true }],
    ["force", { state: "approved", verified: true }],
  ])("%s ends the wait", async (action, expected) => {
    const d = needs();
    await answer(d, action);
    expect(d.task()).toMatchObject({ ...expected, needs: null });
    expect(d.task().history.at(-1).kind).toBe("you");
  });

  it("for the reviewer sends the finding to the author with one more round", async () => {
    const d = needs();
    await answer(d, "reviewer", "keep the keys for 24 hours");
    expect(d.task()).toMatchObject({ state: "active", step: "fix", maxRounds: 4 });
    expect(d.task().outbox.text).toContain("The person decided: keep the keys for 24 hours");
  });

  it("for the author approves, unless another finding blocks", async () => {
    const one = needs();
    await answer(one, "author");
    expect(one.task().step).toBe("verify-wait");

    resetHost();
    const two = needs({ decision: { blocking: ["F1", "F2"] } });
    await answer(two, "author");
    expect(two.task()).toMatchObject({ step: "fix", sent: { 3: expect.arrayContaining(["F2"]) } });
  });

  it.each([
    ["verify", "verify-wait"],
    ["write", "write"],
    ["review", "review"],
    ["fix", "fix"],
    ["decide", "decide"],
  ])("retry does the %s step again", async (step, expected) => {
    const d = needs({ step });
    await answer(d, "retry");
    expect(d.task()).toMatchObject({ state: "active", step: expected, needs: null });
  });

  it("can give the round to Claude for this task only", async () => {
    const d = needs({ step: "review" });
    addAgent("old");
    d.set({ reviewer: "old" });
    host.known = [{ key: "claude", name: "Claude Code", installed: true, run: ["claude"] }];
    await answer(d, "claude-reviewer");

    expect(host.commands).toContainEqual({ name: "pane.close", args: { pane: "pane-old" } });
    expect(d.task()).toMatchObject({ step: "review", round: 3, reviewerSwap: { agent: { key: "claude" } } });
    expect(execsOf("herdr-app").at(-1).args.join(" ")).toContain("claude-opus-5-6");
    expect(d.now().reviewer.agent.key).toBe("codex");
  });
});
