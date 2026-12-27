import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { CLEAN_TASK } from "../review/run.js";

const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
let dir;
afterEach(() => rmSync(dir, { recursive: true, force: true }));

// A real repo: the clean-up script is shell, and its point is how git treats a checked-out branch.
function repo() {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "drove-clean-")));
  const root = join(dir, "repo");
  execFileSync("git", ["init", "-q", "-b", "main", root]);
  git(root, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "init");
  return root;
}

it("deletes a merged branch that the author's slot still has checked out, and keeps the slot", () => {
  const root = repo();
  const slot = join(dir, "slot-1");
  git(root, "worktree", "add", "-q", "-b", "feat/task", slot);

  execFileSync("sh", ["-c", CLEAN_TASK, "sh", root, "feat/task", slot]);

  expect(git(root, "branch", "--list", "feat/task")).toBe("");
  expect(git(root, "worktree", "list")).toContain(slot);
  expect(git(slot, "rev-parse", "--abbrev-ref", "HEAD")).toBe("HEAD");
});

it("leaves the branch of another slot alone", () => {
  const root = repo();
  const slot = join(dir, "slot-2");
  git(root, "worktree", "add", "-q", "-b", "feat/next", slot);
  git(root, "branch", "feat/task");

  execFileSync("sh", ["-c", CLEAN_TASK, "sh", root, "feat/task", slot]);

  expect(git(root, "branch", "--list", "feat/task")).toBe("");
  expect(git(slot, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feat/next");
});
