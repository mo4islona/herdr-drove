import { addAgent, host } from "herdr";
import { addRun, fileOf, makeRun, runById, schedule, tickTask } from "../../review/run.js";

const REVIEWER = { agent: { key: "codex", run: ["codex"] }, model: "gpt", efforts: ["medium", "high"], effort: "high" };

/** One drove with its author, and short helpers to move it on. */
export function drove(tasks, options = {}) {
  addAgent("author");
  const run = makeRun({
    source: { machine: undefined, cwd: "/code/aurora", space: "s1", tab: "tab1", tabName: "aurora" },
    author: "author",
    authorAgent: { label: "Claude Code" },
    reviewer: REVIEWER,
    plan: "plan.md",
    base: "main",
    parallel: 1,
    tasks: tasks.map((t, i) => ({ n: i + 1, title: `Task ${i + 1}`, body: "", effort: "standard", after: null, ...t })),
    ...options,
  });
  // Slot 1 in a worktree, as after its first move. `ownCheckout` keeps it in the person's checkout.
  if (!options.ownCheckout) run.slots[0] = { ...run.slots[0], root: "/code/aurora", worktree: "/code/.herdr-worktrees/aurora-s1", v: 2 };
  addRun(run);

  const now = () => runById(run.id);
  const task = (n = 1) => now().tasks.find((t) => t.n === n);
  return {
    now,
    task,
    schedule: () => schedule(now()),
    tick: (n = 1) => tickTask(now(), n),
    file: (name, n = 1) => fileOf(now(), task(n), name),
    write: (name, content, n = 1) => host.files.set(fileOf(now(), task(n), name), JSON.stringify(content)),
    /** Ends the clean-up task that the drove adds after its last task. */
    cleanUp: async () => {
      const clean = now().tasks.find((t) => t.clean);
      Object.assign(clean, { state: "approved", step: null, merged: Date.now() });
      await schedule(now());
    },
    /** Changes a task without the engine, to start a test in the middle of a drove. */
    set: (patch, n = 1) => Object.assign(task(n), patch),
  };
}

export const finding = (id, severity = "bug", status = "new") => ({ id, severity, status, title: `Finding ${id}`, where: "a.ts:1" });
