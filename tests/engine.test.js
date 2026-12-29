import { beforeEach, describe, expect, it } from "vitest";
import { addAgent, execsOf, host, resetHost, sentTo, setAgent } from "herdr";
import { PRESETS, authorKind, coreRule, draftOf, placeRule, resolve, runSplit, saveDraft, splitPlan } from "../review/run.js";
import { drove, finding } from "./fake/drove.js";

beforeEach(resetHost);

// The `claude -p` prompts of the orchestrator, in order.
function orchestratorPrompts(answers) {
  const prompts = [];
  host.programs.claude = (args) => {
    prompts.push(args[args.indexOf("-p") + 1]);
    const answer = answers.shift();
    return { code: 0, stdout: typeof answer === "string" ? answer : JSON.stringify(answer), stderr: "" };
  };
  return prompts;
}

const reviewerArgv = () => {
  const split = execsOf("herdr-app").find((e) => e.args.includes("pane.split") && !e.args.includes("--mod"));
  return JSON.parse(split.args[split.args.indexOf("--argv") + 1]);
};

describe("the split", () => {
  beforeEach(() => saveDraft("tab1", { plan: "plan.md", planBody: "# Plan", source: { cwd: "/code" } }));

  it("streams its events to a log that the dialog reads", async () => {
    host.answers = [{ tasks: [{ title: "A" }] }];
    await runSplit("tab1");

    const call = execsOf("sh")[0];
    expect(call.args).toEqual(expect.arrayContaining(["--output-format", "stream-json", "--verbose"]));
    expect(draftOf("tab1")).toMatchObject({ status: "ready", log: "/tmp/herdr-review/split-tab1.jsonl" });
  });

  it.each([
    ["the orchestrator reports an error", '{"type":"result","is_error":true,"result":"Rate limit"}', "Rate limit"],
    ["the log has no answer", '{"type":"system"}', "stopped with no answer"],
  ])("keeps the error when %s", async (_name, log, error) => {
    host.programs.sh = ([, , path]) => { host.files.set(path, log); return { code: 0, stdout: "", stderr: "" }; };
    await runSplit("tab1");
    expect(draftOf("tab1")).toMatchObject({ status: "error", error: expect.stringContaining(error) });
  });
});

describe("the review depth", () => {
  it("does not set the reviewer's reasoning", async () => {
    const d = drove([{ effort: "quick" }]);
    d.set({ state: "active", step: "write", wait: { terminal: "author", file: d.file("write.json"), turn: 0, since: 0 } });
    d.write("write.json", { pr: 7, branch: "b" });
    await d.tick();
    expect(reviewerArgv()).toContain("model_reasoning_effort=high");
  });

  it("still sets it in a drove from before the reviewer effort", async () => {
    const reviewer = { agent: { key: "codex", run: ["codex"] }, model: "gpt", efforts: ["medium", "high", "xhigh"] };
    const d = drove([{ effort: "deep" }], { reviewer });
    d.set({ state: "active", step: "write", wait: { terminal: "author", file: d.file("write.json"), turn: 0, since: 0 } });
    d.write("write.json", { pr: 7, branch: "b" });
    await d.tick();
    expect(reviewerArgv()).toContain("model_reasoning_effort=xhigh");
  });

  it("tells the orchestrator how strict to be when it decides and arbitrates", async () => {
    const d = drove([{ effort: "quick" }]);
    d.set({ state: "active", step: "decide", pr: 7, branch: "b", round: 1, maxRounds: 1 });
    d.write("r1.json", { findings: [finding("F1")] });
    const prompts = orchestratorPrompts([{ verdict: "fix", blocking: ["F1"] }, { rulings: [{ id: "F1", ruling: "reviewer", reason: "Real." }] }]);

    await d.tick();
    expect(prompts).toHaveLength(2);
    for (const prompt of prompts) expect(prompt).toContain(PRESETS.quick.judge);
  });

  it("does not tell the reviewer which severities block", async () => {
    const d = drove([{ effort: "deep" }]);
    d.set({ state: "active", step: "write", wait: { terminal: "author", file: d.file("write.json"), turn: 0, since: 0 } });
    d.write("write.json", { pr: 7, branch: "b" });
    await d.tick();
    await d.tick();
    const prompt = sentTo(d.task().reviewer)[0];
    expect(prompt).toContain("#7");
    expect(prompt).not.toMatch(/block this task|\{\{block\}\}/);
  });
});

describe("a finding that goes in circles", () => {
  const REPORT = { pattern: "Each fix blocks one spelling.", note: "Use a list of allowed uses.", report: "**Status:** F1 circles." };

  // Round `round` keeps F1 after the author's "fixed" in the round before.
  function keptAgain(round, patch = {}) {
    const d = drove([{}]);
    d.set({ state: "active", step: "decide", pr: 7, branch: "b", round, maxRounds: round, ...patch });
    d.write(`r${round}.json`, { findings: [finding("F1", "bug", "kept")] });
    d.write(`r${round - 1}-reply.json`, { findings: [{ id: "F1", action: "fixed", reason: "Blocked it." }] });
    return d;
  }

  it("counts the rounds in a row that keep a finding after a fix", async () => {
    const d = keptAgain(3, { streaks: { F1: 1, F2: 4 }, maxRounds: 5 });
    host.answers = [{ verdict: "fix", blocking: ["F1"] }];

    await d.tick();
    expect(d.task().streaks).toEqual({ F1: 2 });
    expect(d.task().step).toBe("fix");
  });

  it("gives the author a different method from the orchestrator, once", async () => {
    const d = keptAgain(4, { streaks: { F1: 2 } });
    const prompts = orchestratorPrompts([{ verdict: "fix", blocking: ["F1"] }, REPORT]);

    await d.tick();
    expect(prompts[1]).toContain("t1-r1.md");
    expect(prompts[1]).toContain("t1-r3-reply.json");
    expect(d.task()).toMatchObject({ state: "active", step: "fix", steered: { F1: 4 }, maxRounds: 5 });
    expect(d.task().history.at(-1)).toMatchObject({ kind: "steer" });

    await d.tick();
    expect(sentTo("author").at(-1)).toContain("The orchestrator decided: Use a list of allowed uses.");
  });

  it("goes to the person with the report when it still circles after the new method", async () => {
    const d = keptAgain(5, { streaks: { F1: 3 }, steered: { F1: 4 }, maxRounds: 6 });
    host.answers = [{ verdict: "fix", blocking: ["F1"] }, REPORT];

    await d.tick();
    expect(d.task()).toMatchObject({ state: "needs" });
    expect(d.task().needs).toMatchObject({ reason: "circle", findings: ["F1"], report: REPORT.report, note: REPORT.note });
  });
});

describe("a report for the person", () => {
  it("comes with a round limit, and its note goes to the author on Send with the note", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "decide", pr: 7, branch: "b", round: 3, maxRounds: 3, arbitrations: 2 });
    d.write("r3.json", { findings: [finding("F1")] });
    host.answers = [
      { verdict: "fix", blocking: ["F1"] },
      { pattern: "The fixes converge.", note: "Cover the alias too.", report: "### F1 · Finding F1" },
    ];

    await d.tick();
    expect(d.task().needs).toMatchObject({ reason: "limit", report: "### F1 · Finding F1", note: "Cover the alias too." });

    await resolve(d.now(), d.task(), "steer");
    await d.tick();
    expect(sentTo("author").at(-1)).toContain("The person decided: Cover the alias too.");
  });

  it("falls back to the short summary when the orchestrator gives no report", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "decide", pr: 7, branch: "b", round: 3, maxRounds: 3, arbitrations: 2 });
    d.write("r3.json", { findings: [finding("F1")] });
    host.answers = [{ verdict: "fix", blocking: ["F1"] }, "no json here"];

    await d.tick();
    expect(d.task().needs).toMatchObject({ reason: "limit", report: null, note: null });
    expect(d.task().needs.summary).toContain("round limit");
  });
});

describe("a finding that the arbiter dropped", () => {
  it("goes to the author with the arbiter's reason, so the reviewer can close it", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "decide", pr: 7, branch: "b", round: 3, maxRounds: 3 });
    d.write("r3.json", { findings: [finding("F1"), finding("F2")] });
    host.answers = [
      { verdict: "fix", blocking: ["F1", "F2"] },
      { rulings: [{ id: "F1", ruling: "reviewer", reason: "Real." }, { id: "F2", ruling: "author", reason: "The cost is too high." }] },
    ];

    await d.tick();
    expect(d.task()).toMatchObject({ step: "fix", sent: { 3: ["F1", "F2"] } });

    await d.tick();
    const prompt = sentTo("author").at(-1);
    expect(prompt).toContain("Answer these findings: F1.");
    expect(prompt).toContain("The arbiter dropped these findings, so do not fix them.");
    expect(prompt).toContain("F2: The cost is too high.");
  });
});

describe("the write step", () => {
  function written(content) {
    const d = drove([{}]);
    d.set({ state: "active", step: "write", wait: { terminal: "author", file: d.file("write.json"), turn: 0, since: 0 } });
    if (content) d.write("write.json", content);
    return d;
  }

  it("goes to review when the author finishes", async () => {
    const d = written({ pr: 7, branch: "b" });
    setAgent("author", { status: "done", turn: 1 });
    await d.tick();
    expect(d.task()).toMatchObject({ state: "active", step: "review", pr: 7, round: 1 });
  });

  it("reads the file again when the author is still writing it", async () => {
    const d = written({ branch: "b" });
    host.programs.sleep = () => { d.write("write.json", { pr: 7, branch: "b" }); };
    await d.tick();
    expect(d.task()).toMatchObject({ step: "review", pr: 7 });
  });

  it("needs the person when the file still has no PR", async () => {
    const d = written({ branch: "b" });
    await d.tick();
    expect(d.task()).toMatchObject({ state: "needs", needs: { summary: "The author wrote no PR number." } });
  });

  it("goes to review on Send again when the PR came after the check", async () => {
    const d = written(null);
    d.set({ state: "needs", needs: { reason: "stalled" } });
    d.write("write.json", { pr: 7, branch: "b" });

    await resolve(d.now(), d.task(), "retry");
    expect(d.task()).toMatchObject({ state: "active", step: "review", pr: 7 });
    expect(d.task().outbox.terminal).toBe(d.task().reviewer);
    expect(d.task().outbox.text).not.toContain("of a review run: **Task 1**");
  });

  it("starts the task again on Send again when there is no PR", async () => {
    const d = written(null);
    d.set({ state: "needs", needs: { reason: "stalled" } });

    await resolve(d.now(), d.task(), "retry");
    expect(d.task()).toMatchObject({ state: "active", step: "write" });
    expect(d.task().outbox.text).toContain("**Task 1**");
  });
});

describe("a drove note", () => {
  it("goes with every prompt to the agents", async () => {
    const d = drove([{}]);
    d.now().note = "Do not edit soundness.md.";
    await d.schedule();
    await d.tick();
    expect(sentTo("author")[0]).toMatch(/\*\*Task 1\*\*[\s\S]*\n\nDo not edit soundness\.md\.$/);
  });

  it("changes nothing when the drove has none", async () => {
    const d = drove([{}]);
    await d.schedule();
    await d.tick();
    expect(sentTo("author")[0]).not.toContain("undefined");
  });
});

describe("the full test set", () => {
  it("runs for as many tasks at a time as the repo allows", async () => {
    const d = drove([{}, {}, {}], { verifyLimit: 2 });
    for (const n of [1, 2, 3]) d.set({ state: "active", step: "verify-wait", pr: 6 + n, branch: `b${n}` }, n);

    for (const n of [1, 2, 3]) await d.tick(n);
    expect([1, 2, 3].map((n) => d.task(n).step)).toEqual(["verify", "verify", "verify-wait"]);

    await d.tick(1);
    d.write("verify.json", { passed: true, summary: "212 passed" }, 1);
    await d.tick(1);
    expect(d.task(1).state).toBe("approved");

    await d.tick(3);
    expect(d.task(3).step).toBe("verify");
  });

  it("does not count a task in verify that needs the person", async () => {
    const d = drove([{}, {}, {}], { verifyLimit: 2 });
    d.set({ state: "needs", step: "verify", pr: 7, branch: "a" }, 1);
    d.set({ state: "active", step: "verify", pr: 8, branch: "b" }, 2);
    d.set({ state: "active", step: "verify-wait", pr: 9, branch: "c" }, 3);

    await d.tick(3);
    expect(d.task(3).step).toBe("verify");
  });

  it("has no limit in a drove from before the setting", async () => {
    const d = drove([{}, {}, {}]);
    for (const n of [1, 2, 3]) d.set({ state: "active", step: "verify-wait", pr: 6 + n, branch: `b${n}` }, n);
    for (const n of [1, 2, 3]) await d.tick(n);
    expect([1, 2, 3].map((n) => d.task(n).step)).toEqual(["verify", "verify", "verify"]);
  });
});

describe("the tests of the write and fix steps", () => {
  async function prompts(options) {
    const d = drove([{}], options);
    await d.schedule();
    const write = d.task().outbox.text;

    d.set({ state: "active", step: "decide", round: 1, pr: 7, branch: "b", outbox: null });
    d.write("r1.json", { findings: [finding("F1")] });
    host.answers = [{ verdict: "fix", blocking: ["F1"], summary: "F1 is real." }];
    await d.tick();
    return [write, d.task().outbox.text];
  }

  it("are only the near ones when the drove merges", async () => {
    for (const text of await prompts({ merge: "squash" })) {
      expect(text).toContain("Run only the tests near your change");
      expect(text).toContain("after the approval and before the merge");
      expect(text).not.toContain("{{");
    }
  });

  it("cover the change when no verify step follows", async () => {
    for (const text of await prompts({ merge: null })) {
      expect(text).toContain("Run only the tests that cover your change.");
      expect(text).not.toContain("before the merge");
      expect(text).not.toContain("{{");
    }
  });
});

describe("the full test set every N merged tasks", () => {
  const merged = (d, ...ns) => { for (const n of ns) d.set({ state: "approved", step: null, pr: 6 + n, branch: `b${n}`, verified: true, merged: Date.now() }, n); };

  it("leaves only the PR's tests to the verify step", async () => {
    const d = drove([{}], { checkEvery: 10 });
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
    await d.tick();
    expect(d.task().outbox.text).toContain("the drove runs them with the full test set after every 10 merged tasks.");
  });

  // Repo notes can ask for heavy self-checks after each change; run per task, they make each verify step a full run.
  it("leaves the repo-wide self-checks to the check task", async () => {
    const d = drove([{}], { checkEvery: 10 });
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
    await d.tick();

    const text = d.task().outbox.text;
    expect(text).toContain("Do not run the full test set or the self-check commands of the whole repo");
    expect(text).not.toContain("the self-checks that the repo's notes ask for");
  });

  it("keeps the full test set in the verify step of a drove from before", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
    await d.tick();
    expect(d.task().outbox.text).toContain("Run the full test set the way the repo's notes say");
  });

  it("adds a check task after N merges, and starts it before the next task", async () => {
    const d = drove([{}, {}, {}], { checkEvery: 2 });
    merged(d, 1, 2);

    await d.schedule();
    expect(d.task(4)).toMatchObject({ checkpoint: true, covers: [1, 2], state: "active", step: "write" });
    expect(d.task(3).state).toBe("queued");

    await d.tick(4);
    expect(sentTo("author")[0]).toContain("**run the full test set**");
    expect(sentTo("author")[0]).toContain("since the last full run: 1, 2.");
  });

  it("ends the check task with no PR when all tests pass", async () => {
    const d = drove([{}, {}], { checkEvery: 1 });
    merged(d, 1);
    await d.schedule();
    await d.tick(3);

    d.write("write.json", { passed: true, summary: "812 passed" }, 3);
    await d.tick(3);
    expect(d.task(3)).toMatchObject({ state: "approved", merged: expect.any(Number) });
    expect(d.task(3).history.at(-1)).toMatchObject({ kind: "tests", text: "812 passed" });
    expect(d.task(3).reviewer).toBeUndefined();
  });

  it("reviews the fix of a check task that found failures", async () => {
    const d = drove([{}, {}], { checkEvery: 1 });
    merged(d, 1);
    await d.schedule();
    await d.tick(3);

    d.write("write.json", { pr: 50, branch: "check-3", summary: "Fixed a flaky wait" }, 3);
    await d.tick(3);
    expect(d.task(3)).toMatchObject({ state: "active", step: "review", pr: 50 });
  });

  it("removes the test files of the run in one task after all other tasks", async () => {
    const d = drove([{}, {}], { checkEvery: 10 });
    merged(d, 1);
    d.set({ state: "active", step: "write" }, 2);
    await d.schedule();
    expect(d.now().tasks.some((t) => t.clean)).toBe(false);

    merged(d, 2);
    await d.schedule();
    d.set({ state: "approved", step: null, merged: Date.now() }, 3);
    await d.schedule();
    expect(d.task(4)).toMatchObject({ clean: true, state: "active", step: "write" });

    await d.tick(4);
    expect(sentTo("author").at(-1)).toContain(`find each file and folder whose name starts with \`${d.now().id}-\``);

    d.write("write.json", { summary: "Removed 9 folders, 160 GB" }, 4);
    await d.tick(4);
    expect(d.task(4).history.at(-1)).toMatchObject({ kind: "clean", text: "Removed 9 folders, 160 GB" });
    await d.schedule();
    expect(d.now().status).toBe("done");
    expect(d.now().tasks.filter((t) => t.checkpoint)).toHaveLength(1);
  });

  it("runs once more after the last merge, then the drove ends", async () => {
    const d = drove([{}], { checkEvery: 10 });
    merged(d, 1);

    await d.schedule();
    expect(d.task(2)).toMatchObject({ checkpoint: true, covers: [1] });
    expect(d.now().status).toBe("running");

    d.set({ state: "approved", step: null, merged: Date.now() }, 2);
    await d.schedule();
    expect(d.task(3)).toMatchObject({ clean: true });
    await d.cleanUp();
    expect(d.now().status).toBe("done");
    expect(d.now().tasks).toHaveLength(3);
  });

  it("adds no check task in a drove from before the setting", async () => {
    const d = drove([{}]);
    merged(d, 1);
    await d.schedule();
    await d.cleanUp();
    expect(d.now()).toMatchObject({ status: "done" });
    expect(d.now().tasks.filter((t) => t.checkpoint)).toEqual([]);
  });
});

describe("the clean-up after a task", () => {
  const cleanCalls = () => execsOf("sh").filter((e) => e.args[1].includes("worktree prune"));

  function approvedTask(patch = {}) {
    const d = drove([{}]);
    d.set({ state: "approved", step: null, pr: 7, branch: "limits", verified: true, ...patch });
    host.programs.sh = (args) => (args[1].includes("rev-parse") ? { code: 0, stdout: "/code/aurora\n", stderr: "" } : undefined);
    return d;
  }

  it("removes the task's branch and extra worktrees after the merge, and keeps the slots", async () => {
    const d = approvedTask();
    d.now().slots[0].worktree = "/code/.herdr-worktrees/aurora-s1";
    await d.schedule();

    expect(d.task().merged).toEqual(expect.any(Number));
    expect(cleanCalls()).toHaveLength(1);
    expect(cleanCalls()[0].args.slice(3)).toEqual(["/code/aurora", "limits", "/code/.herdr-worktrees/aurora-s1"]);
  });

  it("cleans nothing when the merge fails", async () => {
    const d = approvedTask();
    host.programs.gh = (args) => (args[1] === "merge" ? { code: 1, stdout: "", stderr: "Base branch was modified" } : undefined);
    await d.schedule();
    expect(cleanCalls()).toHaveLength(0);
  });

  it("does not stop the drove when the clean-up fails", async () => {
    const d = approvedTask();
    host.programs.sh = () => ({ code: 1, stdout: "", stderr: "no git" });
    await d.schedule();
    expect(d.task().merged).toEqual(expect.any(Number));
    await d.cleanUp();
    expect(d.now().status).toBe("done");
  });

  it("keeps the slot's test folder and its build for the next task", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
    await d.tick();

    const text = d.task().outbox.text;
    expect(text).toContain(`use the folder of this slot, \`${d.now().id}-s1\``);
    expect(text).toContain("Do not remove the folder: the drove removes it after its last task.");
  });
});

describe("the core limit on the test machine", () => {
  const tasks = (n) => Array.from({ length: n }, (_, i) => ({ n: i + 1, state: "queued" }));
  const run = { parallel: 8, verifyLimit: 3, tasks: tasks(12) };

  it("gives each test run before a merge its part of the cores in a CPU set", () => {
    const rule = coreRule(run, "verify", { k: 8 });
    expect(rule).toContain("W=$((N / 3)); F=$((7 * N / 8))");
    expect(rule).toContain('`taskset -c "$CPUS"`');
    expect(rule).not.toContain("nice");
  });

  it("gives the authors half of the machine at a lower priority", () => {
    const rule = coreRule(run, "write", { k: 2 });
    expect(rule).toContain("W=$((N / 4)); F=$((1 * N / 8))");
    expect(rule).toContain('`taskset -c "$CPUS" nice -n 10`');
  });

  it("sets no limit for a drove with one slot", () => {
    expect(coreRule({ parallel: 1, tasks: tasks(5) }, "write")).toBe("");
    expect(coreRule({ parallel: 1, tasks: tasks(5) }, "verify")).toBe("");
  });

  it("gives the last task of a drove all cores", () => {
    const end = { ...run, tasks: [...tasks(12).map((t) => ({ ...t, state: "approved" })), { n: 13, state: "queued", checkpoint: true }] };
    expect(coreRule(end, "check", { k: 1 })).toBe("");
  });

  it("shares the machine only between the tasks that are left", () => {
    const two = { ...run, tasks: [{ n: 1, state: "active", step: "verify" }, { n: 2, state: "queued" }] };
    expect(coreRule(two, "verify", { k: 1 })).toContain("W=$((N / 2))");
  });

  it("puts the limit in the prompts", async () => {
    const d = drove([{}, {}, {}, {}], { parallel: 8, verifyLimit: 3 });
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
    await d.tick();
    expect(d.task().outbox.text).toContain("W=$((N / 3)); F=$((0 * N / 8))");
    expect(d.task().outbox.text).not.toContain("{{");
  });
});

describe("the worktree rule", () => {
  it("tells a slot with a worktree to stay in it, and slot 1 in the checkout to keep off it", () => {
    expect(placeRule({ worktree: "/w/s2" })).toContain("do not run `git worktree add`");
    expect(placeRule({ worktree: null })).toContain("Do the task in a separate worktree");
  });

  it("tells authors in a slot and reviewers not to add worktrees", async () => {
    const d = drove([{}]);
    await d.schedule();
    await d.tick();
    expect(sentTo("author")[0]).toContain("You already work in a worktree of your own");

    d.write("write.json", { pr: 7, branch: "b" });
    await d.tick();
    await d.tick();
    expect(sentTo(d.task().reviewer)[0]).toContain("Do not run `git worktree add`");
  });
});

describe("slot 1", () => {
  const ROOT = (args) => (args[1].includes("rev-parse --show-toplevel") ? { code: 0, stdout: "/code/aurora\n", stderr: "" } : undefined);

  it("moves out of the person's checkout before its first task, and the tab's agent stays the person's", async () => {
    const d = drove([{}], { ownCheckout: true });
    host.programs.sh = ROOT;
    await d.schedule();

    const slot = d.now().slots[0];
    expect(slot).toMatchObject({ k: 1, worktree: "/code/.herdr-worktrees/aurora-s1", cwd: "/code/.herdr-worktrees/aurora-s1" });
    expect(slot.author).not.toBe("author");
    expect(execsOf("sh").some((e) => e.args[1].includes("worktree add") && e.args.includes("/code/.herdr-worktrees/aurora-s1"))).toBe(true);
    expect(d.task()).toMatchObject({ state: "active", slot: 1 });

    await d.tick();
    expect(sentTo("author")).toEqual([]);
    expect(sentTo(slot.author)[0]).toContain("**Task 1**");
  });

  it("stays in the checkout while its task is open", async () => {
    const d = drove([{}, {}], { ownCheckout: true, parallel: 1 });
    host.programs.sh = ROOT;
    d.set({ state: "active", step: "fix", slot: 1 });
    await d.schedule();
    expect(d.now().slots[0]).toMatchObject({ author: "author", worktree: null });
    expect(d.task(2).state).toBe("queued");
  });

  it("frees the task branch from other worktrees before a verify step", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "support-re-exports", slot: 1 });
    await d.tick();
    const free = execsOf("sh").find((e) => e.args[1].includes("worktree remove") && !e.args[1].includes("branch -D"));
    expect(free.args.slice(3)).toEqual(["/code/aurora", "support-re-exports", "/code/.herdr-worktrees/aurora-s1"]);
  });
});

describe("a failed test run", () => {
  async function failedVerify() {
    const d = drove([{}]);
    d.set({ state: "active", step: "verify", pr: 7, branch: "b", wait: { terminal: "author", file: d.file("verify.json"), turn: 0, since: 0 } });
    d.write("verify.json", { passed: false, summary: "checker::limits timed out." });
    await d.tick();
    return d;
  }

  it("asks the person, with the author's summary", async () => {
    const d = await failedVerify();
    expect(d.task().state).toBe("needs");
    expect(d.task().needs).toMatchObject({ reason: "tests", summary: "The full test set failed: checker::limits timed out." });
  });

  it("lets the author fix every failure of the last run on Fix the failures", async () => {
    const d = await failedVerify();
    await resolve(d.now(), d.task(), "fix");
    expect(d.task()).toMatchObject({ state: "active", step: "verify-wait" });

    await d.tick();
    const text = d.task().outbox.text;
    expect(text).toContain("fix every failure of the last run and any merge conflict, also when this PR did not cause them");
    expect(text).toContain("checker::limits timed out.");
    expect(d.task().fixAll).toBeNull();
  });

  it("keeps the usual rule on Run the tests again", async () => {
    const d = await failedVerify();
    await resolve(d.now(), d.task(), "retry");
    await d.tick();
    const text = d.task().outbox.text;
    expect(text).toContain("If a test fails because of this PR or the merge");
    expect(text).not.toContain("fix every failure");
  });
});

describe("a run after a merge conflict", () => {
  it("does not wait in the test run line, and runs only the tests of the conflict", async () => {
    const d = drove([{}, {}, {}], { verifyLimit: 2 });
    d.set({ state: "active", step: "verify", pr: 7, branch: "a" }, 1);
    d.set({ state: "active", step: "verify", pr: 8, branch: "b" }, 2);
    d.set({ state: "active", step: "verify-wait", pr: 9, branch: "c", syncs: 1 }, 3);

    await d.tick(3);
    expect(d.task(3).step).toBe("verify");
    expect(d.task(3).outbox.text).toContain("Run only the tests that cover the files with conflicts");
    expect(d.task(3).outbox.text).not.toContain("Run the full test set");
  });
});

describe("a test that fails on the base too", () => {
  it("does not fail the PR", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
    await d.tick();
    expect(d.task().outbox.text).toContain("A test that fails on `origin/main` in the same way is not a failure of this PR");
  });
});

describe("a new session for each task", () => {
  it("finds the agent from the key, or from the icon of an older drove", () => {
    expect(authorKind({ authorAgent: { key: "codex", label: "GPT-6.3" } })).toBe("codex");
    expect(authorKind({ authorAgent: { label: "Opus 5.6", icon: "my-icons/claude.svg" } })).toBe("claude");
    expect(authorKind({ authorAgent: { label: "Claude Code" } })).toBe("claude");
  });

  it("clears a used Claude author whose label is the model name", async () => {
    const d = drove([{}, {}], { authorAgent: { label: "Opus 5.6", icon: "my-icons/claude.svg" } });
    d.set({ state: "skipped", started: 1, slot: 1 });
    await d.schedule();
    await d.tick(2);
    expect(sentTo("author")[0]).toBe("/clear");
  });
});

describe("the output rule", () => {
  it("asks authors for short command output", async () => {
    const d = drove([{}]);
    await d.schedule();
    await d.tick();
    expect(sentTo("author")[0]).toContain("Keep command output short");
  });
});

describe("a new session for a test run", () => {
  it("clears the author before a verify step", async () => {
    const d = drove([{}]);
    d.set({ state: "active", step: "verify-wait", pr: 7, branch: "b" });
    await d.tick();
    await d.tick();
    expect(sentTo("author")[0]).toBe("/clear");
    expect(sentTo("author")[1]).toContain("The reviewer approved pull request #7");
  });

  it("keeps the session when the author fixes the failures of the last run", async () => {
    const d = drove([{}]);
    d.set({ state: "needs", step: "verify", pr: 7, branch: "b", needs: { reason: "tests", summary: "2 failed." } });
    await resolve(d.now(), d.task(), "fix");
    await d.tick();
    await d.tick();
    expect(sentTo("author")[0]).toContain("fix every failure of the last run");
  });
});

describe("a task that needs several earlier tasks", () => {
  it("starts only after the tasks in waitsFor merge too", async () => {
    const d = drove([{}, {}, { after: 1, waitsFor: [2] }], { parallel: 2 });
    addAgent("slot2");
    d.now().slots.push({ k: 2, author: "slot2", tab: "tab2", cwd: "/w", worktree: "/w2", root: "/code/aurora", v: 2 });
    d.set({ state: "approved", pr: 7, merged: 1 }, 1);
    d.set({ state: "active", step: "write", slot: 2 }, 2);
    await d.schedule();
    expect(d.task(3).state).toBe("queued");

    d.set({ state: "approved", pr: 8, merged: 2 }, 2);
    await d.schedule();
    expect(d.task(3).state).toBe("active");
  });

  it("keeps only earlier task numbers from the split", async () => {
    host.answers.push({ tasks: [{ title: "A" }, { title: "B" }, { title: "C", after: 1, waitsFor: [2, 1, 3, 9, "x"] }] });
    const { tasks } = await splitPlan("plan.md", "/code/aurora", undefined, undefined, "The plan.");
    expect(tasks[2]).toMatchObject({ after: 1, waitsFor: [2] });
  });
});
