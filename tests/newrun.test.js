import { beforeEach, describe, expect, it } from "vitest";
import { host, resetHost, shared } from "herdr";
import { NewRun, splitActivity } from "../review/newrun.js";

beforeEach(resetHost);

const CLAUDE = {
  key: "claude", name: "Claude Code", run: ["claude"], family: "anthropic",
  models: [{ id: "claude-opus-5-6", name: "Opus 5.6", efforts: ["low", "medium", "high"] }],
};
const CODEX = {
  key: "codex", name: "Codex", run: ["codex"], family: "openai",
  models: [{ id: "gpt", name: "GPT", efforts: ["low", "high"] }],
};

// A dialog with no rendering: only its choices and its draft.
function dialog(source = { tab: "tab1", cwd: "/code", family: "anthropic" }) {
  const view = Object.create(NewRun.prototype);
  Object.assign(view, { source, list: [CLAUDE, CODEX], menu: null, search: { blur: () => {} } });
  view.restore();
  return view;
}

const line = (event) => JSON.stringify(event);
const delta = (text) => line({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text } } });
const tool = (name, input) => line({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });

describe("the split progress", () => {
  it("shows the tools that the orchestrator ran, with paths in the repo", () => {
    const log = [tool("Read", { file_path: "/code/docs/plan.md" }), tool("Grep", { pattern: "verify" }), tool("Glob", { pattern: "**/*.ts" })].join("\n");
    expect(splitActivity(log, "/code")).toEqual({
      steps: ["Reads docs/plan.md", 'Searches for "verify"', "Looks for **/*.ts"],
      titles: [],
      writing: false,
    });
  });

  it("shows each task title as soon as the orchestrator writes it", () => {
    const log = [delta('{"tasks":[{"title":"Add the '), delta('runner"},{"title":"Fix \\"x\\""},{"ti')].join("\n");
    expect(splitActivity(log, "/code")).toMatchObject({ titles: ["Add the runner", 'Fix "x"'], writing: true });
  });

  it("skips a line that the orchestrator is still writing", () => {
    expect(splitActivity(`${tool("Read", { file_path: "/a" })}\n{"type":"assi`, "/code").steps).toEqual(["Reads /a"]);
    expect(splitActivity(null, "/code")).toEqual({ steps: [], titles: [], writing: false });
  });
});

describe("the effort of each role", () => {
  it("is medium by default", () => {
    const view = dialog();
    expect(["author", "reviewer", "orchestrator"].map((role) => view.effortOf(role))).toEqual(["medium", "high", "medium"]);
  });

  it("falls back to a level that the model supports", () => {
    const view = dialog();
    view.setRoleEffort("reviewer", "medium", { notify: () => {} });
    expect(view.effortOf("reviewer")).toBe("high");
  });

  it("has no select for the agent of the tab", () => {
    const view = dialog({ tab: "tab1", cwd: "/code", terminal: "t1", program: "Claude Code", family: "anthropic" });
    expect(view.author.tab).toBe(true);
    expect(view.effortsOf("author")).toEqual([]);
    expect(view.effortOf("author")).toBeNull();
  });

  it("keeps the last choice for the next drove", () => {
    const first = dialog();
    first.choose("author", { agent: CODEX, model: CODEX.models[0] }, { notify: () => {} });
    first.setRoleEffort("orchestrator", "low", { notify: () => {} });
    expect(shared("review.drove-roles")).toMatchObject({ author: { key: "codex" }, orchestrator: { effort: "low" } });

    const next = dialog({ tab: "tab2", cwd: "/code", family: "anthropic" });
    expect(next.author.agent.key).toBe("codex");
    expect(next.effortOf("orchestrator")).toBe("low");
  });

  it("prefers the draft of the tab to the last choice", () => {
    host.shared["review.drafts"] = { tab1: { author: { key: "claude", model: "claude-opus-5-6", effort: "high" } } };
    host.shared["review.drove-roles"] = { author: { key: "codex", model: "gpt", effort: "low" } };
    const view = dialog();
    expect(view.author.agent.key).toBe("claude");
    expect(view.effortOf("author")).toBe("high");
  });
});

describe("the base branch", () => {
  const git = (answers) => {
    host.programs.git = (args) => answers[args[0]] ?? { code: 1, stdout: "", stderr: "" };
  };

  it("is the repo's default branch, not the checked-out one", async () => {
    git({ "symbolic-ref": { code: 0, stdout: "origin/main\n", stderr: "" }, branch: { code: 0, stdout: "feat/old\n", stderr: "" } });
    expect(await dialog().baseBranch()).toBe("main");
  });

  it("asks GitHub when the clone does not know the default branch", async () => {
    git({ branch: { code: 0, stdout: "feat/old\n", stderr: "" } });
    host.programs.gh = () => ({ code: 0, stdout: "trunk\n", stderr: "" });
    expect(await dialog().baseBranch()).toBe("trunk");
  });

  it("takes the checked-out branch as the last choice", async () => {
    git({ branch: { code: 0, stdout: "feat/old\n", stderr: "" } });
    host.programs.gh = () => ({ code: 1, stdout: "", stderr: "no repo" });
    expect(await dialog().baseBranch()).toBe("feat/old");
  });
});

describe("the test runs at once", () => {
  const cx = { notify: () => {} };
  const field = () => ({ value: () => "", set_value: () => {} });

  it("has no limit below the tasks at once in a new repo", () => {
    const view = dialog();
    expect(view.testRuns()).toBe(view.parallel());
  });

  it("is kept for each repo", () => {
    const view = Object.assign(dialog(), { repo: "/code", testRunsField: field() });
    view.setTestRuns(2, cx);

    const sameRepo = Object.assign(dialog({ tab: "tab2", cwd: "/code/sub", family: "anthropic" }), { repo: "/code" });
    const otherRepo = Object.assign(dialog({ tab: "tab3", cwd: "/other", family: "anthropic" }), { repo: "/other" });
    expect(sameRepo.testRuns()).toBe(2);
    expect(otherRepo.testRuns()).toBe(otherRepo.parallel());
  });
});

describe("the full test set interval", () => {
  it("suggests 10 merged tasks in a new repo, and keeps the value for each repo", () => {
    const view = Object.assign(dialog(), { repo: "/code", checkEveryField: { set_value: () => {} } });
    expect(view.checkEvery()).toBe(10);

    view.setCheckEvery(15, { notify: () => {} });
    const sameRepo = Object.assign(dialog({ tab: "tab2", cwd: "/code", family: "anthropic" }), { repo: "/code" });
    expect(sameRepo.checkEvery()).toBe(15);
  });
});

describe("the full test set choice", () => {
  const cx = { notify: () => {} };

  it("runs the full set every N merged tasks by default", () => {
    expect(dialog().fullTests()).toBe("every");
  });

  it("keeps the choice before each merge for the repo", () => {
    const view = Object.assign(dialog(), { repo: "/code" });
    view.setFullTests("merge", cx);
    const next = Object.assign(dialog({ tab: "tab2", cwd: "/code", family: "anthropic" }), { repo: "/code" });
    expect(next.fullTests()).toBe("merge");
  });
});

describe("the run tab", () => {
  const start = async () => {
    host.shared["review.drafts"] = { tab1: { status: "ready", plan: "/code/plan.md", planBody: "# Plan", tasks: [{ n: 1, title: "A", body: "a", effort: "standard" }] } };
    const view = Object.assign(dialog(), { base: "main" });
    await view.launch();
    return shared("review.runs")[0];
  };

  it("has only the run panel when the drove starts its own author", async () => {
    const run = await start();

    const tabs = host.execs.filter((e) => e.program === "herdr-app" && e.args[1] === "tab.new").map((e) => e.args);
    expect(tabs).toHaveLength(1);
    expect(tabs[0]).toContain("--mod");
    const panel = host.panes.find((p) => p.pane === run.panel);
    expect(panel).toMatchObject({ mod: "review", terminal: null });
    expect(run).toMatchObject({ author: null, tab: panel.tab });
    expect(run.authorArgv[0]).toBe("claude");
  });
});

describe("the folder of the tab", () => {
  it("stops the split and names the folder when it is gone", async () => {
    host.programs.test = () => ({ code: 1, stdout: "", stderr: "" });
    const view = dialog({ tab: "tab1", cwd: "/code/.herdr-worktrees/aurora-s1", family: "anthropic" });
    view.planBox = { value: () => "# Plan" };

    await view.checkFolder();
    view.split({ notify: () => {} });

    expect(view.folderError()).toContain("/code/.herdr-worktrees/aurora-s1");
    expect(host.shared["review.drafts"]?.tab1?.status).toBeUndefined();
  });

  it("names a folder that is not in a git repo", async () => {
    host.programs.test = () => ({ code: 0, stdout: "", stderr: "" });
    host.programs.git = () => ({ code: 128, stdout: "", stderr: "fatal: not a git repository" });
    const view = dialog({ tab: "tab1", cwd: "/home/me", family: "anthropic" });
    await view.checkFolder();
    expect(view.folderError()).toContain("not in a git repo: /home/me");
  });

  it("gives no error for a folder in a repo", async () => {
    host.programs.test = () => ({ code: 0, stdout: "", stderr: "" });
    host.programs.git = () => ({ code: 0, stdout: "/code\n", stderr: "" });
    const view = dialog();
    await view.checkFolder();
    expect(view.folderError()).toBeNull();
  });
});
