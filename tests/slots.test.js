import { execFile, execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { execsOf, host, resetHost } from "herdr";
import { closeSlots, runById, updateRun } from "../review/run.js";
import { drove } from "./fake/drove.js";

let folder;
let root;

const real = (program) => (args, { cwd }) => new Promise((done) => {
  execFile(program, args, { cwd }, (error, stdout, stderr) => done({ code: error?.code ?? 0, stdout, stderr }));
});

// A real repo with ignored files that a worktree needs. The global git config must not change the result.
beforeEach(() => {
  resetHost();
  folder = realpathSync(mkdtempSync(join(tmpdir(), "drove-test-")));
  root = join(folder, "aurora");
  mkdirSync(join(root, "node_modules/left"), { recursive: true });
  writeFileSync(join(root, "CLAUDE.local.md"), "notes");
  writeFileSync(join(root, "Cargo.toml"), "");

  const git = (...args) => execFileSync("git", args, { cwd: root, env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });
  git("init", "-q", "-b", "main");
  git("add", "Cargo.toml");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "first");

  host.programs.sh = real("sh");
  host.programs.test = real("test");
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

it("opens a second slot in a worktree and removes it at the end", async () => {
  const argv = ["/bin/claude", "--resume", "abc", "--model", "opus", "--continue"];
  host.programs.hc = ([command]) => (command === "get" ? { code: 0, stdout: JSON.stringify({ foreground: { argv } }), stderr: "" } : undefined);
  const source = { cwd: root, space: "s1", tab: "tab1", tabName: "aurora" };
  const d = drove([{}, {}], { source, parallel: 2 });

  await d.schedule();
  const slot = d.now().slots[1];
  const worktree = join(folder, ".herdr-worktrees/aurora-s2");
  expect(d.now().tasks.map((t) => [t.state, t.slot])).toEqual([["active", 1], ["active", 2]]);
  expect(slot).toMatchObject({ k: 2, worktree, cwd: worktree });
  expect(readFileSync(join(worktree, "CLAUDE.local.md"), "utf8")).toBe("notes");
  expect(lstatSync(join(worktree, "node_modules")).isSymbolicLink()).toBe(true);

  // The same model as the first author, but not its session, and a build folder of its own.
  const opened = execsOf("herdr-app").find((e) => e.args[1] === "tab.new").args;
  expect(JSON.parse(opened[opened.indexOf("--argv") + 1]))
    .toEqual(["env", `CARGO_TARGET_DIR=${worktree}/target`, "/bin/claude", "--model", "opus"]);

  await closeSlots(d.now());
  expect(existsSync(worktree)).toBe(false);
  expect(existsSync(join(root, "node_modules/left"))).toBe(true);
  expect(host.commands).toContainEqual({ name: "tab.close", args: { id: slot.tab } });
});

it("gives a slot the author command line of the drove when the run tab has no agent", async () => {
  host.programs.hc = () => { throw new Error("no agent to ask"); };
  const source = { cwd: root, space: "s1", tab: null, tabName: "aurora" };
  const d = drove([{}, {}], { source, author: null, authorArgv: ["claude", "--model", "opus"], parallel: 2, ownCheckout: true });

  await d.schedule();
  const worktree = join(folder, ".herdr-worktrees/aurora-s1");
  const opened = execsOf("herdr-app").find((e) => e.args[1] === "tab.new").args;
  expect(JSON.parse(opened[opened.indexOf("--argv") + 1]))
    .toEqual(["env", `CARGO_TARGET_DIR=${worktree}/target`, "claude", "--model", "opus"]);

  await closeSlots(d.now());
});

it("puts the slots beside the main checkout when the drove starts in a worktree", async () => {
  const inWorktree = join(folder, ".herdr-worktrees/aurora-s1");
  execFileSync("git", ["worktree", "add", "-q", "--detach", inWorktree], { cwd: root });
  const source = { cwd: inWorktree, space: "s1", tab: "tab1", tabName: "aurora" };
  const d = drove([{}, {}], { source, parallel: 2 });

  await d.schedule();
  expect(d.now().slots[1]).toMatchObject({ root, worktree: join(folder, ".herdr-worktrees/aurora-s2") });
  await closeSlots(d.now());
});

it("closes every slot tab before it removes the worktrees, in one shell", async () => {
  const source = { cwd: root, space: "s1", tab: "tab1", tabName: "aurora" };
  const d = drove([{}, {}, {}], { source, parallel: 3 });
  await d.schedule();
  const tabs = d.now().slots.filter((s) => s.worktree).map((s) => s.tab);
  host.commands.length = 0;
  host.execs.length = 0;

  await closeSlots(d.now());
  expect(host.commands.filter((c) => c.name === "tab.close").map((c) => c.args.id)).toEqual(tabs);
  expect(execsOf("sh").filter((e) => e.args[1].includes("worktree remove"))).toHaveLength(1);
});

it("keeps a slot folder that another open drove started in", async () => {
  const source = { cwd: root, space: "s1", tab: "tab1", tabName: "aurora" };
  const first = drove([{}, {}], { source, parallel: 2 });
  await first.schedule();
  const slot = first.now().slots[1];

  const second = drove([{}], { source: { ...source, cwd: slot.worktree, tab: "tab2" } });
  expect(runById(second.now().id).cwd).toBe(slot.worktree);

  await closeSlots(first.now());
  expect(existsSync(slot.worktree)).toBe(true);

  updateRun(second.now().id, { status: "done" });
  await closeSlots(first.now());
  expect(existsSync(slot.worktree)).toBe(false);
});
