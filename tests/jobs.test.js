import { beforeEach, describe, expect, it } from "vitest";
import { addAgent, host, resetHost } from "herdr";
import {
  addJob, currentSource, defaultReviewer, dropJob, familyOf, jobs, pullRequests, reviewerArgv, reviewers,
  supportedEffort, targetVars, template, updateJob,
} from "../review/jobs.js";

beforeEach(resetHost);

describe("reviewer choice", () => {
  const claude = { key: "claude", family: "anthropic", models: [{}] };
  const codex = { key: "codex", family: "openai", models: [{}] };
  const gemini = { key: "gemini", family: "google", models: [] };

  it("prefers another family that has a model choice", () => {
    expect(defaultReviewer([claude, gemini, codex], "anthropic")).toBe(codex);
    expect(defaultReviewer([claude, gemini], "anthropic")).toBe(gemini);
    expect(defaultReviewer([claude], "anthropic")).toBe(claude);
    expect(defaultReviewer([], "anthropic")).toBeUndefined();
  });

  it("knows the family from the app, the program or the key", () => {
    expect(familyOf({ app: "claude-code" })).toBe("anthropic");
    expect(familyOf({ program: { key: "codex" } })).toBe("openai");
    expect(familyOf({ key: "unknown" })).toBeNull();
    expect(familyOf(null)).toBeNull();
  });

  it("uses an effort that the model supports", () => {
    expect(supportedEffort(["low", "high"], "low")).toBe("low");
    expect(supportedEffort(["low", "high"], "max")).toBe("high");
    expect(supportedEffort(["low", "medium"], "max")).toBe("medium");
    expect(supportedEffort(undefined, "max")).toBeUndefined();
  });

  it("builds the command line of each agent", () => {
    expect(reviewerArgv({ key: "claude", run: ["claude"] }, "m", "high")).toEqual(["claude", "--model", "m", "--effort", "high"]);
    expect(reviewerArgv({ key: "codex", run: ["codex"] }, "m", "high")).toEqual(["codex", "-m", "m", "-c", "model_reasoning_effort=high"]);
    expect(reviewerArgv({ key: "gemini", run: ["gemini"] }, "m", "high")).toEqual(["gemini"]);
    expect(reviewerArgv({ key: "claude", run: ["claude"] }, null, null)).toEqual(["claude"]);
  });
});

describe("reviewers", () => {
  const agent = (key, installed = true) => ({ key, installed, name: key, run: [key] });
  const model = (slug, priority, visibility = "list") => ({
    slug, priority, visibility, display_name: slug, supported_reasoning_levels: [{ effort: "high" }],
  });

  it("lists the installed agents, with the tunable ones first", async () => {
    host.known = [agent("gemini"), agent("kimi", false), agent("claude")];
    expect((await reviewers()).map((a) => a.key)).toEqual(["claude", "gemini"]);
  });

  it("reads the visible Codex models in priority order, and the default from the config", async () => {
    host.known = [agent("codex")];
    host.files.set("/fake-home/.codex/models_cache.json", JSON.stringify({ models: [model("b", 2), model("a", 1), model("c", 0, "hide")] }));
    host.files.set("/fake-home/.codex/config.toml", 'model = "b"\nmodel_reasoning_effort = "high"\n');

    const [codex] = await reviewers();
    expect(codex.models.map((m) => m.id)).toEqual(["a", "b"]);
    expect(codex).toMatchObject({ family: "openai", model: "b", effort: "high" });
  });

  it("keeps Codex without models when its cache is broken", async () => {
    host.known = [agent("codex")];
    host.files.set("/fake-home/.codex/models_cache.json", "{");
    expect((await reviewers())[0].models).toEqual([]);
  });
});

describe("currentSource", () => {
  beforeEach(() => {
    host.spaces = [{ id: "s1", name: "aurora", folder: "/code/aurora", active: true, tabs: [{ id: "tab1", name: "1", active: true }] }];
  });

  it("finds the agent of the tab when a shell has the focus", () => {
    addAgent("shell", { focused: true, cwd: "/tmp" });
    addAgent("author", { cwd: "/code/aurora", program: { agent: true, key: "claude", name: "Claude Code" } });
    expect(currentSource()).toMatchObject({ terminal: "author", family: "anthropic", cwd: "/code/aurora", tabName: "aurora / 1" });
  });

  it("falls back to the space folder, and to null with no tab", () => {
    expect(currentSource()).toMatchObject({ terminal: null, cwd: "/code/aurora" });
    host.spaces = [];
    expect(currentSource()).toBeNull();
  });
});

describe("pullRequests", () => {
  const pr = { number: 7, title: "Limits", headRefName: "limits", author: null, isDraft: true };

  it("marks the PR of the current branch", async () => {
    host.programs.gh = () => ({ code: 0, stdout: JSON.stringify([pr, { ...pr, number: 8, headRefName: "other" }]), stderr: "" });
    host.programs.git = () => ({ code: 0, stdout: "limits\n", stderr: "" });
    const { prs, branch } = await pullRequests("/code");
    expect(branch).toBe("limits");
    expect(prs.map((p) => [p.number, p.current, p.author, p.draft])).toEqual([[7, true, "", true], [8, false, "", true]]);
  });

  it("gives the gh error", async () => {
    host.programs.gh = () => ({ code: 1, stdout: "", stderr: "no login\n" });
    await expect(pullRequests("/code")).rejects.toThrow("no login");
  });
});

it("tells only a new author to check the PR branch out", () => {
  const pr = { number: 7, title: "Limits", branch: "limits", current: false };
  expect(targetVars(null).target).toBe("the current branch");
  expect(targetVars({ ...pr, current: true }).access).toContain("is checked out here");
  expect(targetVars(pr).access).toContain("must not check it out");
  expect(targetVars(pr, { author: true }).access).toContain("gh pr checkout 7");
});

it("adds, changes and drops jobs", () => {
  addJob({ id: "a" });
  addJob({ id: "b" });
  updateJob("a", { round: 2 });
  dropJob("b");
  expect(jobs()).toEqual([{ id: "a", round: 2, created: expect.any(Number) }]);
});

it("fills a template and keeps an unknown placeholder", async () => {
  const text = await template("run-write", { title: "Limits" });
  expect(text).toContain("**Limits**");
  expect(text).toContain("{{file}}");
});
