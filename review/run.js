import { shared, setShared, exec, readTextFile, notify, run as herdrRun, panes } from "herdr";
import { DIR, template, reviewerArgv, reviewers, supportedEffort } from "./jobs.js";
import { isLive, statusOf, turnAfterSend, turnOf } from "./state.js";
import { parsePlan } from "./plan.js";
import { sendText, splitPane, openTab, openRunPanel } from "./start.js";

/** The orchestrator's review depth of a task. `block`: the finding severities that keep a task from approval. */
// `judge`: how strict the orchestrator is in each decision and arbitration.
export const PRESETS = {
  quick: {
    label: "Quick", rounds: 1, block: ["bug"],
    judge: "Review depth: quick. The change is small and has a low risk. Keep only the problems that are clearly real. When a fix costs more than it gives, drop the finding.",
  },
  standard: {
    label: "Standard", rounds: 3, block: ["bug", "complexity"],
    judge: "Review depth: standard. Keep the real problems. Drop a finding only when it is clearly wrong or its fix costs more than it gives.",
  },
  deep: {
    label: "Deep", rounds: 5, block: ["bug", "complexity", "reuse", "comment"],
    judge: "Review depth: deep. The change has a high risk. Keep every real problem, also a small one. When you are not sure, keep the finding.",
  },
};

// A drove from before the reviewer effort took the effort from the review depth.
const OLD_DEPTH_EFFORT = { quick: "medium", standard: "high", deep: "xhigh" };

/** The orchestrator: one stateless `claude -p` call per decision, so a long run cannot fill its context. */
export const ORCHESTRATOR = { label: "Opus 5.6", model: "claude-opus-5-6", effort: "high" };

// A command that starts a new session in place: the pane, its flags and its permission mode stay.
const NEW_SESSION = { claude: "/clear", codex: "/new" };

// The authors' agent program. A drove from before `key` keeps only the model label and the icon.
export function authorKind(run) {
  const a = run.authorAgent ?? {};
  const hint = `${a.key ?? ""} ${a.label ?? ""} ${a.icon ?? ""}`.toLowerCase();
  if (/codex|openai/.test(hint)) return "codex";
  if (/claude/.test(hint)) return "claude";
  return null;
}

/** How many tasks of a new run are in work at once. A run from before slots has no field and does one at a time. */
export const DEFAULT_PARALLEL = 3;

const KEY = "review.runs";
const READY_TIMEOUT_MS = 600000;
const ORCHESTRATOR_TIMEOUT_MS = 600000;
const STALL_GRACE_MS = 30000;

/** Every run, also finished ones, until the person closes its panel. */
export const runs = () => shared(KEY) ?? [];
export const runById = (id) => runs().find((r) => r.id === id);
export const addRun = (run) => setShared(KEY, [...runs(), run]);
export const dropRun = (id) => setShared(KEY, runs().filter((r) => r.id !== id));

/** Applies `patch` to a run. A function patch gets the current run, so two quick updates cannot undo each other. */
export function updateRun(id, patch) {
  const apply = (r) => ({ ...r, ...(typeof patch === "function" ? patch(r) : patch) });
  setShared(KEY, runs().map((r) => (r.id === id ? apply(r) : r)));
}

export function updateTask(id, n, patch) {
  updateRun(id, (r) => ({ tasks: r.tasks.map((t) => (t.n === n ? { ...t, ...patch } : t)) }));
}

/** The task that holds the run now: the active one, or the one that waits for the person. */
export const currentTask = (run) => run.tasks.find((t) => t.state === "active" || t.state === "needs") ?? null;

const isOpen = (task) => task.state === "active" || task.state === "needs";
export const openTasks = (run) => run.tasks.filter(isOpen);
export const parallelOf = (run) => run.parallel ?? 1;

/** The tasks that must finish before `task` starts: the one it builds on, then `waitsFor`. */
export const depsOf = (run, task) => [task.after, ...(task.waitsFor ?? [])]
  .filter(Number.isInteger)
  .map((n) => run.tasks.find((x) => x.n === n))
  .filter(Boolean);

/** The author slots, each an agent in a worktree. A drove starts with slot 1 in the person's checkout, until that slot is free. */
export const slotsOf = (run) => run.slots ?? [{ k: 1, author: run.author, tab: run.tab, cwd: run.cwd, worktree: null }];
export const slotOf = (run, task) => slotsOf(run).find((s) => s.k === (task.slot ?? 1)) ?? slotsOf(run)[0];
export const authorOf = (run, task) => slotOf(run, task).author;

export const fileOf = (run, task, name) => `${run.dir}/t${task.n}-${name}`;

function log(run, task, kind, text) {
  const entry = { kind, text, at: Date.now() };
  updateRun(run.id, (r) => ({
    tasks: r.tasks.map((t) => (t.n === task.n ? { ...t, history: [...(t.history ?? []), entry] } : t)),
  }));
}

// --- The orchestrator ---------------------------------------------------------------------

// `dirs`: folders outside `cwd` that it may read, such as the run's review files.
// `who`: the drove's orchestrator model, ORCHESTRATOR when the drove has none of its own.
// `log`: a file that gets the event stream while the call runs, so a view can show the progress.
async function orchestrate(name, vars, cwd, dirs = [], who = ORCHESTRATOR, log = null) {
  const prompt = await template(name, vars);
  const args = [
    "-p", prompt,
    ...dirs.flatMap((d) => ["--add-dir", d]),
    "--model", who.model,
    "--effort", who.effort ?? ORCHESTRATOR.effort,
    "--no-session-persistence",
    ...(log ? ["--output-format", "stream-json", "--verbose", "--include-partial-messages"] : ["--output-format", "text"]),
    "--disallowedTools", "Bash Edit Write NotebookEdit WebFetch WebSearch",
  ];
  // exec gives the output only at the end, so the stream goes to a file.
  const res = log
    ? await exec("sh", ["-c", 'claude "$@" < /dev/null > "$0"', log, ...args], { cwd, timeout: ORCHESTRATOR_TIMEOUT_MS })
    : await exec("claude", args, { cwd, timeout: ORCHESTRATOR_TIMEOUT_MS });
  if (res.code !== 0) throw new Error(res.stderr.trim() || `The orchestrator failed (${name})`);
  const text = log ? resultOf(await readTextFile(log)) : res.stdout;

  // The model can wrap the JSON in a code fence or a sentence.
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (!json) throw new Error(`The orchestrator gave no JSON (${name})`);
  return JSON.parse(json);
}

// --- Drafts: a New run dialog's work, kept while the dialog is closed ------------------------

const DRAFTS = "review.drafts";

/** One draft per tab: the plan, the split state ("requested", "splitting", "ready", "error") and the tasks. */
export const drafts = () => shared(DRAFTS) ?? {};
export const draftOf = (tab) => drafts()[tab] ?? null;

export function saveDraft(tab, patch) {
  const all = drafts();
  setShared(DRAFTS, { ...all, [tab]: { ...(all[tab] ?? {}), ...patch } });
}

export function dropDraft(tab) {
  const { [tab]: _dropped, ...rest } = drafts();
  setShared(DRAFTS, rest);
}

/** Runs a requested split. The Button calls it, so the split goes on when the dialog closes. */
export async function runSplit(tab) {
  const draft = draftOf(tab);
  const log = `${DIR}/split-${tab}.jsonl`;
  saveDraft(tab, { status: "splitting", started: Date.now(), error: null, log });

  try {
    await exec("mkdir", ["-p", DIR]);
    const { tasks, acceptance, goal, exact } = await splitPlan(draft.plan, draft.source.cwd, draft.source.machine, draft.orchestrator ?? ORCHESTRATOR, draft.planBody, log);
    if (!draftOf(tab)) return;
    if (tasks.length === 0) throw new Error("The orchestrator found no tasks in the plan.");
    saveDraft(tab, { status: "ready", tasks, acceptance, goal, exact, finished: Date.now() });
    const how = exact ? "as written in" : "from";
    notify({
      title: exact ? "The plan is read" : "The plan is split",
      body: `${tasks.length} tasks ${how} ${draft.plan}. Click to check the efforts and start the drove.`,
      level: "success",
      action: { name: "review.run" },
    });
  } catch (e) {
    if (draftOf(tab)) saveDraft(tab, { status: "error", error: String(e?.message ?? e) });
  }
}

/** The name of a drove: the plan's first heading, else its file name. */
export function planTitle(text, name) {
  const heading = (text ?? "").match(/^#{1,3}\s+(.+)$/m)?.[1]?.trim();
  if (heading) return heading;
  return name ? name.split("/").pop().replace(/\.\w+$/, "").replace(/[-_]+/g, " ") : null;
}

const texts = (list) => (Array.isArray(list) ? list : []).map((x) => String(x ?? "").trim()).filter(Boolean);

/**
 * The tasks of a plan, and the acceptance criteria of the whole plan.
 * A plan in the exact format keeps its tasks as written; the orchestrator splits a plan in free text.
 */
// `body`: a pasted plan, in place of the file at `planPath`.
export async function splitPlan(planPath, cwd, machine, who = ORCHESTRATOR, body = null, log = null) {
  const plan = body ?? await readTextFile(planPath.startsWith("/") ? planPath : `${cwd}/${planPath}`, { on: machine });
  if (!plan) throw new Error(`No plan at ${planPath}`);

  const exact = parsePlan(plan);
  if (exact) return { ...exact, exact: true };

  const out = await orchestrate("run-plan", { plan }, cwd, [], who, log);
  const tasks = (out.tasks ?? []).map((t, i) => ({
    n: i + 1,
    title: String(t.title),
    body: String(t.body ?? ""),
    effort: PRESETS[t.effort] ? t.effort : "standard",
    after: Number.isInteger(t.after) && t.after >= 1 && t.after <= i ? t.after : null,
    waitsFor: (Array.isArray(t.waitsFor) ? t.waitsFor : []).filter((n) => Number.isInteger(n) && n >= 1 && n <= i && n !== t.after),
    criteria: texts(t.criteria),
  }));
  const acceptance = texts(out.acceptance).map((text, i) => ({ id: `A${i + 1}`, text }));
  return { goal: String(out.goal ?? ""), acceptance, tasks, exact: false };
}

// --- Messages to the agents ---------------------------------------------------------------

/** Queues `text` for an agent. The tick sends it when the agent is idle, then waits for `file`. */
function queue(run, task, terminal, text, file, patch = {}, extra = {}) {
  updateTask(run.id, task.n, { ...patch, outbox: { terminal, text, file, ...extra }, wait: null });
}

/** `shellOnly`: the agent reports "working" only for a background shell, so the text ends no turn. */
async function deliver(run, task, shellOnly = false) {
  const { terminal, text, file, reset } = task.outbox;

  // The reset leaves the outbox first, so a failed prompt send does not clear the session again.
  if (reset) {
    await newSession(terminal, reset);
    updateTask(run.id, task.n, { outbox: { terminal, text, file } });
  }

  // `run.note`: a rule that the person gave the drove after its start, for every agent.
  const note = runById(run.id)?.note;
  const guidance = run.checkEvery === "final" && task.step === "review"
    ? "For complexity findings also give impact. Use low for optional simplification. Report unmet acceptance criteria, missing required tests and correctness issues as bugs."
    : "";
  const prompt = [text, note, guidance].filter(Boolean).join("\n\n");

  const turn = shellOnly ? turnOf(terminal) : turnAfterSend(terminal);
  await sendText(terminal, prompt, file);
  const since = Date.now();
  updateTask(run.id, task.n, { outbox: null, wait: { terminal, file, turn, since },
    phases: [...(task.phases ?? []), { step: task.step, at: since }] });
}

async function newSession(terminal, command) {
  const res = await exec("hc", ["send", terminal, command], { timeout: 60000 })
    .catch((e) => ({ code: -1, stderr: String(e?.message ?? e) }));
  if (res.code !== 0) throw new Error(`The author did not start a new session: ${res.stderr.trim() || "hc send failed"}`);

  // The new session takes a prompt only after its screen settles.
  await exec("sleep", ["3"]);
}

// The final answer in a `stream-json` log.
function resultOf(stream) {
  const events = (stream ?? "").split("\n").filter(Boolean).map((line) => {
    try {
      return JSON.parse(line);
    } catch {
      return null;
    }
  });
  const result = [...events].reverse().find((e) => e?.type === "result");
  if (!result) throw new Error("The orchestrator stopped with no answer.");
  if (result.is_error) throw new Error(String(result.result ?? "The orchestrator failed."));
  return String(result.result ?? "");
}

// `task.reviewerSwap`: a reviewer that the person chose for this task only.
function reviewerArgvFor(run, task) {
  const r = task.reviewerSwap ?? run.reviewer;
  const wanted = r.effort ?? OLD_DEPTH_EFFORT[task.effort];
  return reviewerArgv(r.agent, r.model, supportedEffort(r.efforts, wanted));
}

const prVars = (task) => ({ pr: String(task.pr), branch: task.branch });

const listOf = (items) => items.map((c) => `- ${c}`).join("\n");

// The task's checks: the author must meet each one, and the reviewer checks each one.
function criteriaRule(task) {
  if (!task.criteria?.length) return "";
  return `\nThe task is done only when each of these checks holds:\n\n${listOf(task.criteria)}\n\nIn the PR description, show for each check how it holds: a test name, a command and its result, or a file and line.\n`;
}

// The reviewer gets the task itself, so a PR that does only a part of it does not pass as correct code.
function taskText(task) {
  const body = task.body?.trim() ? `\n\n${task.body.trim()}` : "";
  const checks = task.criteria?.length ? `\n\nThe task is done when:\n\n${listOf(task.criteria)}` : "";
  return `The task of this PR: **${task.title}**${body}${checks}`;
}

const DONE_RULE = "Check that the change does the whole task. A part of the task that the change does not do, or that only a stub, a TODO, a skipped test or a placeholder does, is a `bug` with impact `high`. Title it `Not done: <what is missing>`.";

// The drove id keeps the test folders of two droves on one test machine apart, so a clean-up knows whose they are.
// One folder for each slot: a slot runs one task at a time, and its next task reuses the build.
// The clean-up task at the end removes all `<run id>-` names, also those of agents that chose their own.
export const testFolder = (run, task, slot = slotOf(run, task)) => `${run.id}-s${slot.k}`;

// Slot 1 works in the person's own checkout, which can hold their uncommitted work.
export const placeRule = (slot) => (slot?.worktree
  ? "You already work in a worktree of your own: do not run `git worktree add`. Switch branches in the current folder."
  : "This folder is the person's own checkout: do not switch its branch, and do not change, stash or commit its uncommitted files. Do the task in a separate worktree.");

// A task with no `after` field comes from a run before dependencies: it stacks on the last approved task.
function baseOf(run, task) {
  if (task.after === undefined) {
    const previous = [...run.tasks].reverse().find((t) => t.n < task.n && t.state === "approved" && t.branch);
    return run.stack && previous ? previous.branch : run.base;
  }

  const dep = task.after ? run.tasks.find((t) => t.n === task.after) : null;
  if (!dep) return run.base;
  if (dep.state === "approved" && dep.branch) return dep.branch;
  return dep.base ?? run.base;
}

// The findings of one severity that finished tasks left open and no author answered, as a task text.
async function leftovers(run, task) {
  const items = [];

  for (const t of run.tasks) {
    if (t.n === task.n || t.state !== "approved" || !t.round) continue;

    const last = await readJson(fileOf(run, t, `r${t.round}.json`), run.machine);
    const answered = new Set();
    for (let r = 1; r <= t.round; r++) {
      const reply = await readJson(fileOf(run, t, `r${r}-reply.json`), run.machine);
      for (const f of reply?.findings ?? []) answered.add(f.id);
    }

    for (const f of last?.findings ?? []) {
      const open = f.status === "new" || f.status === "kept";
      if (f.severity !== task.collect || !open || answered.has(f.id)) continue;
      items.push(`- Task ${t.n} (PR #${t.pr}), ${f.id}: ${f.title} (\`${f.where}\`). Details: \`${fileOf(run, t, `r${t.round}.md`)}\`.`);
    }
  }
  if (items.length === 0) return "";

  return [
    `Earlier tasks of this drove merged with these ${task.collect} findings open. No author answered them:`,
    "",
    ...items,
    "",
    "For each one, check that it still applies to the current code, then remove the duplicate with the smallest change:",
    "share the helper, type or list that exists. Skip a finding that no longer applies, and say why in the PR description.",
  ].join("\n");
}

// With merge on, every dependency is merged before a task starts, so each task starts from the remote base branch.
async function startTask(run, task, slot = slotOf(run, task)) {
  const base = run.merge ? run.base : baseOf(run, task);
  const remotes = await exec("git", ["remote"], { cwd: run.cwd, on: run.machine }).catch(() => null);
  const remote = remotes?.stdout.trim().split("\n")[0];
  const from = run.merge && remote ? `${remote}/${base}` : base;

  // A clean-up task gets its findings when it starts, so it also sees the tasks that ended last.
  let body = task.body;
  if (task.collect) {
    body = await leftovers(run, task);
    if (!body) {
      updateTask(run.id, task.n, { state: "skipped", step: null });
      log(run, task, "decision", `No ${task.collect} finding is left without an answer.`);
      return;
    }
    updateTask(run.id, task.n, { body });
  }

  // A check that runs again must not read the answer of its last run.
  if (task.accept) await exec("rm", ["-f", fileOf(run, task, "write.json")], { on: run.machine });

  const text = task.accept
    ? await template("run-accept", {
      n: String(task.n), place: placeRule(slot), folder: testFolder(run, task, slot), cores: coreRule(run, "check", slot), base, from,
      goal: run.goal?.trim() || "(The plan states no goal.)", criteria: listOf((run.acceptance ?? []).map((a) => `${a.id}: ${a.text}`)), file: fileOf(run, task, "write.json"),
    })
    : task.clean
    ? await template("run-clean", { n: String(task.n), place: placeRule(slot), id: run.id, file: fileOf(run, task, "write.json") })
    : task.checkpoint
    ? await template("run-check", { n: String(task.n), place: placeRule(slot), folder: testFolder(run, task, slot), cores: coreRule(run, "check", slot), base, from, covers: task.covers.join(", "), file: fileOf(run, task, "write.json") })
    : await template("run-write", {
      n: String(task.n), place: placeRule(slot), folder: testFolder(run, task, slot), cores: coreRule(run, "write", slot), total: String(run.tasks.length), title: task.title, body,
      base, from, file: fileOf(run, task, "write.json"), tests: testRule(run), criteria: criteriaRule(task),
    });

  // An author that did a task before gets a new session. Slot 1's first task keeps the session, which can hold the plan.
  const used = run.tasks.some((t) => t.n !== task.n && t.started && (t.slot ?? 1) === slot.k);
  const reset = used ? NEW_SESSION[authorKind(run)] ?? null : null;

  updateTask(run.id, task.n, { state: "active", step: "write", round: 0, base, slot: slot.k, started: Date.now() });
  queue(run, { ...task, state: "active" }, slot.author, text, fileOf(run, task, "write.json"), {}, { reset });
}

// `renew`: a new reviewer takes over the round. A later round gives it the files of the previous one.
async function startReview(run, task, round, renew = false) {
  const file = fileOf(run, task, `r${round}.md`);
  const json = fileOf(run, task, `r${round}.json`);

  const text = round === 1
    ? await template("run-review", { ...prVars(task), title: task.title, task: taskText(task), done: DONE_RULE, file, json })
    : await template("run-rereview", {
      ...prVars(task), task: taskText(task), done: DONE_RULE, file, json,
      previous: fileOf(run, task, `r${round - 1}.json`),
      reply: fileOf(run, task, `r${round - 1}-reply.json`),
    });

  if (round > 1 && !renew) {
    updateTask(run.id, task.n, { step: "review", round });
    queue(run, task, task.reviewer, text, json);
    return;
  }

  if (renew) closeTerminalPane(task.reviewer);
  const reviewer = await openTaskReviewer(run, task);
  updateTask(run.id, task.n, { step: "review", round, reviewer });
  queue(run, task, reviewer, text, json);
}

function closeTerminalPane(terminal) {
  const pane = terminal && panes().find((p) => p.terminal === terminal);
  if (pane) herdrRun("pane.close", { pane: pane.pane });
}

// A Claude reviewer for one task, when the drove's reviewer cannot review it.
async function claudeReviewer(run) {
  const claude = (await reviewers(run.machine)).find((a) => a.key === "claude");
  if (!claude) throw new Error("Claude Code is not installed.");

  const model = claude.models.find((m) => m.id === "claude-opus-5-6") ?? claude.models[0];
  return {
    agent: { key: claude.key, run: claude.run, icon: claude.icon, tint: claude.tint, name: claude.name },
    model: model?.id ?? null,
    label: model?.name ?? claude.name,
    efforts: model?.efforts ?? [],
    effort: supportedEffort(model?.efforts, run.reviewer?.effort ?? "medium"),
  };
}

// Each task gets a new reviewer, so it starts with no opinion; the slot's previous one closes.
// The split takes the author's folder, so the reviewer sees the task's worktree.
async function openTaskReviewer(run, task) {
  const k = task.slot ?? 1;
  const previous = run.tasks.find((t) => t.n !== task.n && (t.slot ?? 1) === k && !isOpen(t) && t.reviewer && isLive(t.reviewer));
  const oldPane = previous && panes().find((p) => p.terminal === previous.reviewer);
  if (oldPane) herdrRun("pane.close", { pane: oldPane.pane });

  const terminal = authorOf(run, task);
  const author = terminal && panes().find((p) => p.terminal === terminal);
  if (!author) throw new Error("The author pane is gone");
  return splitPane(author, "right", `Review · task ${task.n}`, reviewerArgvFor(run, task));
}

const TEST_PLACE = "Run them where the repo notes say tests run (for example a test server in `CLAUDE.local.md`).";

// Each test run takes all cores by default, and the runs of all slots share one test machine.
// A CPU set limits a command and all its child processes, also the tools that count the cores themselves.
// The runs before a merge share the machine by the verify limit; the authors' short runs share half of it,
// at a lower priority. Each slot starts its set at another core, so the sets of the slots spread over the machine.
export function coreRule(run, step, slot) {
  const before = step === "verify" || step === "check";
  const parallel = parallelOf(run);
  // Near the end of a drove fewer tasks run, so a run gets the cores that no other task can use.
  const left = run.tasks.filter((t) => isOpen(t) || t.state === "queued").length;
  const busy = Math.max(1, Math.min(parallel, left));
  if (run.checkEvery === "final" && before) {
    return "On a shared Linux test host serialize heavy checks with flock $HOME/.drove-heavy.lock COMMAND. Do not start overlapping suites. Reuse passing CI for this exact revision, list any missing coverage and include the tested commit in the summary.";
  }
  if (run.checkEvery === "final" && !before) {
    return "On the shared test host run one focused command at a time with at most two workers, including child processes. Use CARGO_BUILD_JOBS=2 and RUST_TEST_THREADS=2. For a required heavy benchmark, wait for the shared lock with flock $HOME/.drove-heavy.lock COMMAND. Never launch competing copies.";
  }
  const share = before ? Math.min(run.verifyLimit ?? parallel, busy) : Math.ceil(busy / 2);
  if (share <= 1 && (before || busy <= 1)) return "";

  const k = slot?.k ?? 1;
  const cpus = `N=$(nproc); W=$((N / ${Math.max(share, 1)})); F=$((${k - 1} * N / ${parallel})); CPUS=$(seq $F $((F + W - 1)) | awk -v n=$N '{printf "%s%d", (NR > 1 ? "," : ""), $1 % n}')`;
  const prefix = before ? '`taskset -c "$CPUS"`' : '`taskset -c "$CPUS" nice -n 10`';
  const why = before ? "" : " The lower priority lets the tests before a merge go first.";
  return `On a shared test machine, limit the cores: compute the CPU list once with \`${cpus}\`, and start each build and test command there with ${prefix}. The limit then holds for all its child processes.${why}`;
}

// The tests of the write and fix steps. Only a drove that merges has a verify step, which runs the wider set.
function testRule(run, fixing = false) {
  if (run.merge && run.checkEvery === "final") {
    return [
      fixing ? "Run only tests affected by this round's edits. Reuse earlier passes for unchanged code." : "Keep the PR to the requested behavior, its tests and required evidence. Avoid unrelated file edits and report regeneration.",
      "Run the smallest affected tests, required new self-checks, negative controls and targeted build or lint checks. Keep every acceptance criterion. Do not start a full suite or benchmark sweep during development unless the measurement itself is required by this task.",
      TEST_PLACE, "Report the exact focused checks and pending coverage. The full suite runs once on the final merged revision.",
    ].join(" ");
  }
  if (!run.merge) {
    return `Run only the tests that cover your change. ${TEST_PLACE} Do not run the full test set, also when the repo notes ask for it after each change: the drove runs it.`;
  }

  return [
    "Run only the tests near your change: the tests that you added or changed, the test files of the code that you changed, and the build, type check and lint of that code.",
    TEST_PLACE,
    "Do not run wider tests, the full test set or the self-check commands of the whole repo, also when the task or the repo notes ask for them: the drove runs the wider tests one time, after the approval and before the merge.",
    "Still write each test and self-check that the task or the repo notes ask for, and run the new ones.",
    "In the PR, name the tests that you ran, and write that the wider tests run before the merge.",
  ].join(" ");
}

// The author answers every open finding, so no finding stays without an answer.
// A finding that the arbiter dropped gets a rejection with the arbiter's reason; else the reviewer keeps it open and it blocks again.
async function startFix(run, task, ids, note = "", who = "The person") {
  const reply = fileOf(run, task, `r${task.round}-reply.json`);
  const fresh = runById(run.id)?.tasks.find((t) => t.n === task.n) ?? task;
  const review = await readJson(fileOf(run, task, `r${task.round}.json`), run.machine);
  const open = (review?.findings ?? []).filter((f) => (f.status === "new" || f.status === "kept") && !ids.includes(f.id)).map((f) => f.id);

  const dropped = (fresh.decision?.rulings ?? []).filter((r) => r.ruling === "author" && open.includes(r.id));
  const droppedIds = dropped.map((r) => r.id);
  const deferred = new Set((fresh.deferred ?? []).map((f) => f.id));
  const optional = open.filter((id) => !droppedIds.includes(id) && !deferred.has(id));

  const optionalText = optional.length
    ? `These findings do not block the task: ${optional.join(", ")}. Fix each one when the fix is small. Otherwise reject it with a reason. Answer them in the same JSON.`
    : "";
  const droppedText = dropped.length
    ? `The arbiter dropped these findings, so do not fix them. Reject each one in the same JSON, with the arbiter's reason: ${dropped.map((r) => `${r.id}: ${r.reason}`).join(" ")}`
    : "";

  const text = await template("run-fix", {
    ...prVars(task), n: String(task.n), place: placeRule(slotOf(run, task)), folder: testFolder(run, task), cores: coreRule(run, "fix", slotOf(run, task)), review: fileOf(run, task, `r${task.round}.md`),
    ids: ids.join(", "), optional: [optionalText, droppedText, deferred.size ? `Leave deferred findings for a later PR: ${[...deferred].join(", ")}.` : ""].filter(Boolean).join("\n\n"), note: note ? `${who} decided: ${note}` : "", reply,
    tests: testRule(run, true),
  });
  updateTask(run.id, task.n, { step: "fix", sent: { ...(fresh.sent ?? {}), [task.round]: [...ids, ...optional, ...droppedIds] } });
  queue(run, task, authorOf(run, task), text, reply);
}

// With merge on, an approval first runs the full test set; the merge follows when it passes.
async function approve(run, task, how) {
  if (run.merge && !task.verified) {
    updateTask(run.id, task.n, { state: "active", step: "verify-wait", needs: null, wait: null, outbox: null, approval: how });
    log(run, task, "approved", how);
    return;
  }

  const ready = await exec("gh", ["pr", "ready", String(task.pr)], { cwd: run.cwd, on: run.machine }).catch((e) => ({ code: -1, stderr: String(e) }));
  if (ready.code !== 0) notify({ title: `Drove: PR #${task.pr} is still a draft`, body: ready.stderr.trim(), level: "warning" });
  updateTask(run.id, task.n, { state: "approved", step: null, wait: null, outbox: null, needs: null, finished: Date.now() });
  if (!run.merge) log(run, task, "approved", how);
}

const FIX_OWN = "If a test fails because of this PR or the merge, fix the cause with the smallest change. Commit, push, and run the failed tests again. Do not change code that no failed test asks for.";

// The person chose "Fix the failures": the author also fixes failures that this PR did not cause.
const fixAllRule = (last) => `The person asks you to fix every failure of the last run and any merge conflict, also when this PR did not cause them. The last run: ${last} Find the cause of each failure first. A timeout under load is not a cause: run that test again alone. Fix each real cause with the smallest change. Commit, push, and run the failed tests again.`;

async function startVerify(run, task, focusedOnly = false) {
  updateTask(run.id, task.n, { step: "verify", fixAll: null });

  // An old result file from a failed attempt must not count as this one.
  const file = fileOf(run, task, "verify.json");
  await exec("rm", ["-f", file], { on: run.machine });
  const conflict = task.syncs ? `GitHub reports a merge conflict with \`${run.base}\`, so this step is required.` : "";
  // After a merge conflict the tests passed once already: only the merge is new.
  const scope = task.syncs
    ? "The tests of this PR passed before the merge conflict. Run only the tests that cover the files with conflicts, also the tests of code that calls them. Do not run the full test set."
    : run.checkEvery === "final"
    ? "Inspect the final diff and current CI. Reuse successful checks on unchanged code. Run only missing affected tests or checks required by the merge, including regressions and negative controls. Report what was reused and what is pending. The full suite runs once after the last merge."
    : run.checkEvery
    ? `Run the tests that cover this PR's change, also the tests of code that the change calls or that calls it, and the build, type check and lint of that code, the way the repo's notes say (\`AGENTS.md\`, \`CLAUDE.local.md\`). The write step ran only the tests near the change. Do not run the full test set or the self-check commands of the whole repo, also when the task or the repo notes ask for them after each change: the drove runs them with the full test set after every ${run.checkEvery} merged tasks.`
    : "Run the full test set the way the repo's notes say (`AGENTS.md`, `CLAUDE.local.md`).";
  await freeBranch(run, task);
  const fixRule = task.fixAll ? fixAllRule(task.fixAll) : FIX_OWN;
  const text = await template("run-verify", { ...prVars(task), n: String(task.n), place: placeRule(slotOf(run, task)), folder: testFolder(run, task), cores: coreRule(run, "verify", slotOf(run, task)), base: run.base, conflict, file, scope, fixRule });

  // The write and fix history is large, and a test run does not need it. A fix of the last failures does.
  const reset = task.fixAll ? null : NEW_SESSION[authorKind(run)] ?? null;
  const limit = focusedOnly
    ? "\nA previous periodic suite is finishing in the background. Only inspect CI and evidence, and run missing focused checks sequentially with at most two workers. Do not start a heavy run. If a heavy check is necessary, report it as pending with passed=false."
    : "";
  queue(run, task, authorOf(run, task), text + limit, file, {}, { reset });
}

function needYou(run, task, reason, summary, extra = {}) {
  updateTask(run.id, task.n, { state: "needs", needs: { reason, summary, ...extra }, wait: null });
  notify({
    title: `Drove: task ${task.n} needs you`,
    body: summary,
    level: "warning",
    action: { name: "review.showrun" },
  });
}

// --- The decision after a review ----------------------------------------------------------

async function readJson(path, machine) {
  const text = await readTextFile(path, { on: machine }).catch(() => null);
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** A finding that the reviewer kept after the author rejected it. The models disagree, so a person decides. */
function disputed(review, reply) {
  const rejected = new Set((reply?.findings ?? []).filter((f) => f.action === "rejected").map((f) => f.id));
  return (review.findings ?? []).filter((f) => f.status === "kept" && rejected.has(f.id)).map((f) => f.id);
}

async function decide(run, task) {
  const review = await readJson(fileOf(run, task, `r${task.round}.json`), run.machine);
  if (!review) {
    needYou(run, task, "stalled", "The review file is not valid JSON.");
    return;
  }

  const reply = task.round > 1 ? await readJson(fileOf(run, task, `r${task.round - 1}-reply.json`), run.machine) : null;
  const preset = PRESETS[task.effort];
  const late = run.checkEvery === "final" && task.round >= 2;
  const deferred = (review.findings ?? []).filter((f) => late && ["new", "kept"].includes(f.status)
    && (MINOR.includes(f.severity) || (f.severity === "complexity" && f.impact === "low")));
  const skip = new Set(deferred.map((f) => f.id));
  const out = await orchestrate("run-decide", {
    title: task.title, round: String(task.round), max: String(task.maxRounds),
    block: preset.block.join(", "),
    depth: late ? "Defer style, reuse and low-impact complexity. Keep correctness and missing acceptance checks blocking." : preset.judge,
    review: JSON.stringify(review, null, 1), reply: reply ? JSON.stringify(reply, null, 1) : "none",
  }, run.cwd, [], run.orchestrator ?? ORCHESTRATOR);

  const required = late ? (review.findings ?? []).filter((f) =>
    f.severity === "bug" && ["new", "kept"].includes(f.status)).map((f) => f.id) : [];
  const blocking = [...new Set([...(out.blocking ?? []), ...required])].filter((id) => !skip.has(id));
  // A rejected finding that does not block needs no ruling: it cannot hold up the task.
  const severity = new Map((review.findings ?? []).map((f) => [f.id, f.severity]));
  const blocks = (id) => !skip.has(id) && preset.block.includes(severity.get(id));
  const dispute = [...new Set([...(out.disputed ?? []), ...disputed(review, reply)])].filter(blocks);
  const summary = String(out.summary ?? "");
  const streaks = streaksOf(task, review, reply);
  updateTask(run.id, task.n, { deferred, decision: { ...out, blocking, disputed: dispute, round: task.round }, streaks });
  log(run, task, "decision", summary);

  if (dispute.length) {
    await arbitrate(run, task, { review, reply, dispute, blocking, summary });
    return;
  }
  if ((out.verdict === "approve" && !required.length) || blocking.length === 0) {
    await approve(run, task, summary || "No finding blocks the task.");
    return;
  }
  // A new round for minor findings costs more than it finds: the author fixes them once, with no new review.
  const onlyMinor = blocking.every((id) => MINOR.includes(severity.get(id)));
  if (onlyMinor) {
    updateTask(run.id, task.n, { lastFix: true });
    await startFix(run, task, blocking);
    return;
  }

  const circling = blocking.filter((id) => (streaks[id] ?? 0) >= CIRCLE);
  if (circling.length) {
    await steer(run, { ...task, streaks }, circling, blocking, summary);
    return;
  }

  if (task.round >= task.maxRounds) {
    await arbitrate(run, task, { review, reply, dispute: blocking, blocking, summary, limit: true });
    return;
  }
  await startFix(run, task, blocking);
}

const MINOR = ["reuse", "comment", "nit"];

// The reviewer kept a finding this many times in a row after the author said "fixed": the fixes go in circles.
const CIRCLE = 3;

/** For each finding, how many rounds in a row the reviewer kept it after the author's "fixed". */
function streaksOf(task, review, reply) {
  const fixed = new Set((reply?.findings ?? []).filter((f) => f.action === "fixed").map((f) => f.id));
  const before = task.streaks ?? {};
  const streaks = {};
  for (const f of review.findings ?? []) {
    const keptAfterFix = f.status === "kept" && fixed.has(f.id);
    if (keptAfterFix) streaks[f.id] = (before[f.id] ?? 0) + 1;
  }
  return streaks;
}

// One more fix of the same kind gives one more case of the same fault. So the orchestrator reads the whole
// history and tells the author a different method, once. A finding that still circles after that goes to the person.
async function steer(run, task, circling, blocking, summary) {
  const steered = task.steered ?? {};
  const again = circling.some((id) => steered[id] !== undefined);
  const context = `These findings go in circles: the reviewer kept each one ${CIRCLE} or more rounds in a row after the author fixed it.`;
  const report = await reportOf(run, task, circling, again ? "circle" : "limit", context);

  if (again || !report?.note) {
    return askPerson(run, task, "circle", circling, report, report?.pattern || summary || `${circling.join(", ")} go in circles.`);
  }

  const maxRounds = Math.max(task.maxRounds, task.round + 1);
  const marks = Object.fromEntries(circling.map((id) => [id, task.round]));
  updateTask(run.id, task.n, { steered: { ...steered, ...marks }, maxRounds });
  log(run, task, "steer", `${circling.join(", ")} go in circles. ${report.pattern ?? ""} The author gets a different method: ${report.note}`.trim());
  await startFix(run, { ...task, maxRounds }, blocking, report.note, "The orchestrator");
}

// The choices that the panel shows for each reason, so the report can explain them.
const CHOICES = {
  limit: ["Send with the note", "One more round", "Approve as is", "Skip"],
  circle: ["Send with the note", "One more round", "Approve as is", "Skip"],
  dispute: ["Send with the note", "Reviewer is right", "Author is right", "One more round", "Skip"],
};

/** The orchestrator's readable report on these findings: `{ pattern, note, report }`, or null when it fails. */
async function reportOf(run, task, ids, reason, context) {
  const files = [];
  for (let r = 1; r <= task.round; r++) {
    files.push(fileOf(run, task, `r${r}.md`));
    if (r < task.round) files.push(fileOf(run, task, `r${r}-reply.json`));
  }

  const out = await orchestrate("run-report", {
    ...prVars(task), n: String(task.n), title: task.title, ids: ids.join(", "), context,
    files: files.map((f) => `\`${f}\``).join(", "), choices: CHOICES[reason].join(", "),
  }, slotOf(run, task).cwd, [run.dir], run.orchestrator ?? ORCHESTRATOR).catch(() => null);
  if (!out) return null;

  return { pattern: String(out.pattern ?? ""), note: String(out.note ?? "").trim(), report: String(out.report ?? "").trim() };
}

function askPerson(run, task, reason, ids, report, summary) {
  needYou(run, task, reason, summary, { findings: ids, report: report?.report || null, note: report?.note || null });
}

// The orchestrator reads the branch and rules on each disputed finding. The person gets only the findings
// that the code cannot settle. Two arbitrations per task at most, so the models cannot loop for ever.
const MAX_ARBITRATIONS = 2;

// `limit`: the round limit came with blocking findings, and no model rejected them.
async function arbitrate(run, task, { review, reply, dispute, blocking, summary, limit = false }) {
  const reason = limit ? "limit" : "dispute";
  const context = limit
    ? `The review reached its round limit (${task.round} of ${task.maxRounds}), and these findings still block the task. For each one, decide if it is worth one more round.`
    : "The author and the reviewer disagree on these findings.";

  const toPerson = async (ids, text) => {
    const report = await reportOf(run, task, ids, reason, context);
    askPerson(run, task, reason, ids, report, text || summary || "The models disagree on a finding.");
  };
  if ((task.arbitrations ?? 0) >= MAX_ARBITRATIONS) {
    return toPerson(dispute, limit ? "The round limit came, and the arbiter ruled twice already." : "The arbiter ruled twice already, and the models still disagree.");
  }

  const out = await orchestrate("run-arbitrate", {
    ...prVars(task), title: task.title, ids: dispute.join(", "), context, depth: PRESETS[task.effort].judge,
    reviewFile: fileOf(run, task, `r${task.round}.md`),
    review: JSON.stringify(review, null, 1), reply: reply ? JSON.stringify(reply, null, 1) : "none",
  }, slotOf(run, task).cwd, [run.dir], run.orchestrator ?? ORCHESTRATOR).catch(() => null);

  const rulings = (out?.rulings ?? []).filter((r) => dispute.includes(r.id));
  const ruled = (kind) => rulings.filter((r) => r.ruling === kind).map((r) => r.id);
  const settled = new Set([...ruled("reviewer"), ...ruled("author")]);
  const human = dispute.filter((id) => !settled.has(id));
  const text = rulings.map((r) => `${r.id} → ${r.ruling}: ${r.reason}`).join(" ");
  log(run, task, "arbiter", text || "The arbiter gave no ruling.");

  const dropped = new Set(ruled("author"));
  const fix = [...new Set([...blocking.filter((id) => !dropped.has(id)), ...ruled("reviewer")])].filter((id) => !human.includes(id));
  updateTask(run.id, task.n, {
    arbitrations: (task.arbitrations ?? 0) + 1,
    decision: { ...task.decision, blocking: [...fix, ...human], disputed: human, rulings },
  });

  if (human.length) {
    const reasons = rulings.filter((r) => human.includes(r.id)).map((r) => `${r.id}: ${r.reason}`).join(" ");
    return toPerson(human, reasons || `The arbiter could not settle ${human.join(", ")}.`);
  }
  if (fix.length === 0) return approve(run, task, `The arbiter ruled for the author: ${ruled("author").join(", ")}.`);

  // The fix needs one more review to check it.
  const maxRounds = Math.max(task.maxRounds, task.round + 1);
  updateTask(run.id, task.n, { maxRounds });
  await startFix(run, { ...task, maxRounds }, fix, text, "The arbiter");
}

// --- The tick: one step of a run, from facts ----------------------------------------------

async function fileExists(path, machine) {
  return Boolean(await readTextFile(path, { on: machine }).catch(() => null));
}

/** A task that a later task can build on: skipped, or approved and also merged when the drove merges. */
const isFinished = (run, t) => t.state === "skipped" || (t.state === "approved" && (!run.merge || t.merged || t.mergeLeft));

/** The queued tasks that can start now, in plan order. One at a time keeps the plain plan order. */
function readyTasks(run) {
  const queued = run.tasks.filter((t) => t.state === "queued");
  if (parallelOf(run) === 1) return [queued.find((t) => t.checkpoint) ?? queued[0]].filter(Boolean);

  const finished = (dep) => isFinished(run, dep);
  const ready = queued.filter((t) => {
    if (t.checkpoint) return true;
    if (t.after === "all") return run.tasks.every((x) => x.n === t.n || finished(x));
    return depsOf(run, t).every(finished);
  });
  return [...ready.filter((t) => t.checkpoint), ...ready.filter((t) => !t.checkpoint)];
}

// A task that runs the full test set after every `run.checkEvery` merged tasks, and once after the last merge.
// One at a time: a new one waits until the open one ends.
function addCheckpoint(run) {
  if (!run.checkEvery || !run.merge) return;

  const checkpoints = run.tasks.filter((t) => t.checkpoint);
  if (checkpoints.some((t) => !["approved", "skipped"].includes(t.state))) return;

  const covered = new Set(checkpoints.flatMap((t) => t.covers));
  const uncovered = run.tasks.filter((t) => !t.checkpoint && !t.clean && !t.accept && t.merged && !covered.has(t.n)).map((t) => t.n);
  const othersLeft = run.tasks.some((t) => !t.checkpoint && !t.accept && !["approved", "skipped"].includes(t.state));
  const due = run.checkEvery === "final"
    ? uncovered.length > 0 && run.tasks.every((t) => isFinished(run, t))
    : uncovered.length >= run.checkEvery || (uncovered.length > 0 && !othersLeft);
  if (!due) return;

  const n = Math.max(...run.tasks.map((t) => t.n)) + 1;
  const task = {
    n, title: `Full test set after ${uncovered.length} merged tasks`, body: "", effort: "quick", after: null,
    checkpoint: true, periodic: run.checkEvery !== "final", covers: uncovered, state: "queued", step: null, round: 0, maxRounds: PRESETS.quick.rounds, history: [],
  };
  updateRun(run.id, (r) => ({ tasks: [...r.tasks, task] }));
}

// After the last merge, one task checks the plan's acceptance criteria on the base branch.
// A check that found gaps runs again after the task for its gaps ends.
function addAcceptance(run) {
  if (!run.acceptance?.length) return false;

  const last = run.tasks.filter((t) => t.accept).at(-1);
  if (last && !last.gapsTask) return false;

  const n = Math.max(...run.tasks.map((t) => t.n)) + 1;
  const task = {
    n, title: "Check that the plan is done", body: "", effort: "quick", after: null,
    accept: true, state: "queued", step: null, round: 0, maxRounds: PRESETS.quick.rounds, history: [],
  };
  updateRun(run.id, (r) => ({ tasks: [...r.tasks, task] }));
  return true;
}

/** Ends the acceptance check: it passes, or the person sees each criterion that does not hold. */
function endAcceptance(run, task, out) {
  const answers = new Map((Array.isArray(out?.criteria) ? out.criteria : []).map((c) => [String(c.id), c]));
  const results = run.acceptance.map((a) => ({ ...a, met: answers.get(a.id)?.met === true, evidence: String(answers.get(a.id)?.evidence ?? "No answer for this criterion.") }));
  const gaps = results.filter((r) => !r.met);

  if (gaps.length === 0) {
    const now = Date.now();
    updateTask(run.id, task.n, { state: "approved", step: null, wait: null, merged: now, finished: now });
    log(run, task, "accept", `All ${results.length} acceptance criteria hold.`);
    return;
  }

  const ids = gaps.map((g) => g.id).join(", ");
  const report = [
    `**Status:** The plan is not done: ${gaps.length} of ${results.length} acceptance criteria do not hold. Add a task for the gaps.`,
    "",
    ...gaps.map((g) => `- **${g.id}** ${g.text}\n  ${g.evidence}`),
    "",
    "### Your choices",
    "- **Add a task for the gaps**: a new task makes each criterion hold, then the check runs again.",
    "- **Check again**: the check runs again on the current base branch.",
    "- **Accept as is**: the drove ends with these gaps.",
  ].join("\n");
  log(run, task, "accept", `Not done: ${ids}.`);
  needYou(run, task, "accept", `The plan is not done: ${ids} do not hold.`, { report, gaps });
}

// The tasks keep their test folders, so the next task of a slot reuses its build. One last task removes them.
// It returns false when the run had its clean-up already.
function addCleanUp(run) {
  if (run.tasks.some((t) => t.clean)) return false;

  const n = Math.max(...run.tasks.map((t) => t.n)) + 1;
  const task = {
    n, title: "Remove the test files of the run", body: "", effort: "quick", after: null,
    clean: true, state: "queued", step: null, round: 0, maxRounds: PRESETS.quick.rounds, history: [],
  };
  updateRun(run.id, (r) => ({ tasks: [...r.tasks, task] }));
  return true;
}

/** Squash-merges an approved PR. A PR from before merge mode can target the previous task's branch, so it moves to the base first. */
async function mergePr(run, task) {
  const gh = (args) => exec("gh", args, { cwd: run.cwd, on: run.machine, timeout: 120000 })
    .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
  const pr = String(task.pr);
  const failed = (res) => needYou(run, task, "merge", `PR #${pr} did not merge: ${res.stderr.trim() || "gh failed"}`);

  const view = await gh(["pr", "view", pr, "--json", "baseRefName,state,mergeable"]);
  let info = {};
  try {
    info = JSON.parse(view.stdout);
  } catch {}

  if (info.state !== "MERGED") {
    if (info.baseRefName && info.baseRefName !== run.base) {
      const edit = await gh(["pr", "edit", pr, "--base", run.base]);
      if (edit.code !== 0) return failed(edit);
    }

    const merge = await gh(["pr", "merge", pr, "--squash"]);
    if (merge.code !== 0) {
      const conflict = info.mergeable === "CONFLICTING" || /not mergeable|cannot be cleanly created|conflict/i.test(merge.stderr);
      return conflict ? syncBranch(run, task, merge) : failed(merge);
    }
  }

  updateTask(run.id, task.n, { merged: Date.now() });
  log(run, task, "merged", `PR #${pr} is squashed into ${run.base}`);
  await cleanUp(run, task);
}

// Removes the worktrees that hold a branch, so that a slot can switch to it.
// $1: the repo root, $2: the branch, then the worktrees to keep. No --force: a worktree with changes stays.
const FREE_BRANCH = `root=$1; branch=$2; shift 2
git -C "$root" worktree list --porcelain | awk -v b="branch refs/heads/$branch" '/^worktree /{w=substr($0,10)} $0==b{print w}' |
while read -r wt; do
  keep=0
  for k in "$root" "$@"; do [ "$wt" = "$k" ] && keep=1; done
  [ "$keep" = 0 ] && git -C "$root" worktree remove "$wt" 2>/dev/null
done
git -C "$root" worktree prune`;

// After a merge, also the local and the remote branch go. Git keeps a branch that is checked out anywhere,
// and the author's slot still has it: the slot lets it go and keeps its files.
export const CLEAN_TASK = `${FREE_BRANCH}
git -C "$root" worktree list --porcelain | awk -v b="branch refs/heads/$branch" '/^worktree /{w=substr($0,10)} $0==b{print w}' |
while read -r wt; do git -C "$wt" switch --quiet --detach 2>/dev/null; done
git -C "$root" branch -D "$branch" 2>/dev/null
git -C "$root" push --quiet origin --delete "$branch" 2>/dev/null
exit 0`;

async function freeBranch(run, task) {
  const slot = slotOf(run, task);
  if (!slot?.worktree || !task.branch) return;

  const slots = slotsOf(run).map((s) => s.worktree).filter(Boolean);
  await sh(run, `${FREE_BRANCH}\nexit 0`, [slot.root, task.branch, ...slots]).catch(() => {});
}

async function cleanUp(run, task) {
  if (!task.branch || task.branch === run.base) return;
  try {
    const root = await sh(run, 'git -C "$1" rev-parse --show-toplevel', [run.cwd]);
    const slots = slotsOf(run).map((s) => s.worktree).filter(Boolean);
    await sh(run, CLEAN_TASK, [root, task.branch, ...slots]);
  } catch {
    // A clean-up failure leaves files behind, but the task is merged.
  }
}

// The author merges the base into the branch, resolves the conflicts and runs the full set again; the merge follows.
// Its slot can have a new task already; then, and after two tries, the person decides.
const MAX_SYNCS = 2;

function syncBranch(run, task, merge) {
  const k = task.slot ?? 1;
  const slotBusy = openTasks(run).some((t) => t.n !== task.n && (t.slot ?? 1) === k);
  const syncs = (task.syncs ?? 0) + 1;
  if (slotBusy || syncs > MAX_SYNCS || !isLive(authorOf(run, task))) {
    needYou(run, task, "merge", `PR #${task.pr} did not merge: ${merge.stderr.trim() || "gh failed"}`);
    return;
  }

  updateTask(run.id, task.n, { state: "active", step: "verify-wait", verified: false, syncs, needs: null, finished: null });
  log(run, task, "conflict", `PR #${task.pr} has a merge conflict with ${run.base}. The author resolves it.`);
}

/** Starts the tasks that can start, up to the run's limit, and ends a run with no work left. The caller runs one at a time. */
export async function schedule(run) {
  if (run?.status !== "running") return;

  // Only the scheduler merges, so one PR never gets two merges at once.
  if (run.merge) {
    for (const task of run.tasks.filter((t) => t.state === "approved" && !t.merged && !t.mergeLeft)) {
      await mergePr(runById(run.id), task);
    }
    run = runById(run.id);
  }

  addCheckpoint(run);
  run = runById(run.id);

  const queued = run.tasks.some((t) => t.state === "queued");
  if (!queued && openTasks(run).length === 0 && (addAcceptance(run) || addCleanUp(run))) run = runById(run.id);

  const left = run.tasks.some((t) => t.state === "queued");
  if (!left && openTasks(run).length === 0) {
    updateRun(run.id, { status: "done", finished: Date.now() });
    await closeSlots(run);
    return;
  }

  for (const task of readyTasks(run)) {
    const fresh = runById(run.id);
    if (fresh?.status !== "running" || openTasks(fresh).length >= parallelOf(fresh)) return;

    const slot = await freeSlot(fresh);
    if (!slot) return;
    await startTask(runById(run.id), task, slot);
  }
}

/** A step failed: the task waits for the person, and the other tasks go on. */
export function failTask(run, n, error) {
  const task = run.tasks.find((t) => t.n === n);
  if (task) needYou(run, task, "stalled", `A step failed: ${error}`);
}

/** Moves one active task a step on. The caller runs one tick per task at a time. */
export async function tickTask(run, n) {
  if (run?.status !== "running") return;

  const task = run.tasks.find((t) => t.n === n);
  if (task?.state !== "active") return;

  if (!isLive(authorOf(run, task))) {
    needYou(run, task, "closed", "The author agent closed.");
    return;
  }

  // Too many full test sets at once overload the repo's test machine, and then none of them ends.
  // `run.verifyLimit`: the repo's limit; a drove from before it has none.
  // startVerify sets the step before its first await, so the next task counts it.
  if (task.step === "verify-wait") {
    const current = runById(run.id) ?? run;
    const finishing = (t) => current.checkEvery === "final" && t.checkpoint && t.state === "active" && t.step === "write";
    const focusedOnly = current.tasks.some((t) => finishing(t) && t.periodic);
    const verifying = current.tasks.filter((t) => t.n !== task.n && t.state === "active" &&
      (t.step === "verify" || (finishing(t) && !t.periodic))).length;
    // A run after a merge conflict is short, and the base moves on while it waits, so it does not wait in line.
    const limit = task.syncs && current.checkEvery !== "final" ? Infinity : current.verifyLimit ?? Infinity;
    if (verifying < limit) await startVerify(current, task, focusedOnly);
    return;
  }

  // "done" is an agent that finished a turn nobody looked at yet: it takes text as well as "idle".
  if (task.outbox) {
    const terminal = task.outbox.terminal;
    const status = statusOf(terminal);
    const shellOnly = status === "working" && await waitsOnShell(terminal);
    const ready = status === "idle" || status === "done" || shellOnly;
    if (ready) await deliver(run, task, shellOnly);
    else if (status !== "working") await askTrust(run, task);
    return;
  }

  if (task.step === "decide") {
    await decide(run, task);
    return;
  }

  const wait = task.wait;
  if (!wait) return;

  if (await fileExists(wait.file, run.machine)) {
    await advance(run, task);
    return;
  }

  // The agent finished its turn and wrote no file.
  // "blocked" is an agent at a permission prompt: it goes on after the answer, so it has not stopped.
  const status = statusOf(wait.terminal);
  const finished = ["idle", "done"].includes(status);
  const stopped = finished && turnOf(wait.terminal) > wait.turn;
  const late = Date.now() - wait.since > STALL_GRACE_MS;
  if (!isLive(wait.terminal)) {
    needYou(run, task, "closed", "An agent of this task closed.");
    return;
  }

  // A refusal shows as "blocked", the same status as a permission prompt, so only the screen tells them apart.
  const refusal = status === "blocked" && await refused(wait.terminal);
  if (refusal) {
    const isReviewer = task.step === "review";
    needYou(run, task, isReviewer ? "reviewer" : "stalled", `The ${isReviewer ? "reviewer" : "author"} refused the task: ${refusal}`);
    return;
  }

  if (stopped && late && !(await backgroundWork(wait.terminal))) await triage(run, task, wait);
}

// Automatic choices for one step at most, so a wrong choice cannot loop: then the person decides.
const MAX_TRIAGES = 2;

// An agent that stops with no file usually says why in its last message. The orchestrator reads it and picks
// the next step, so a task that only waits for other tasks does not sit with the person.
async function triage(run, task, wait) {
  const missing = `The agent stopped and did not write ${wait.file}.`;
  const key = `${task.step}:${task.round ?? 0}`;
  const tries = task.triaged?.[key] ?? 0;
  if (tries >= MAX_TRIAGES) return needYou(run, task, "stalled", missing);

  updateTask(run.id, task.n, { triaged: { ...(task.triaged ?? {}), [key]: tries + 1 } });
  const out = await askOrchestrator(run, task, wait).catch(() => null);
  if (!out) return needYou(run, task, "stalled", missing);
  const summary = String(out.summary ?? "").trim() || missing;

  if (out.action === "wait") {
    const waits = waitsOf(run, task, out.waitsFor);
    if (waits) {
      updateTask(run.id, task.n, { state: "queued", step: null, wait: null, outbox: null, slot: null, started: null, ...waits });
      log(run, task, "steer", summary);
      return;
    }
  }

  if (out.action === "again") {
    log(run, task, "steer", summary);
    const fresh = runById(run.id);
    return resolve(fresh, fresh.tasks.find((t) => t.n === task.n), "retry");
  }

  needYou(run, task, "stalled", summary, { report: String(out.report ?? "").trim() || null });
}

async function askOrchestrator(run, task, wait) {
  const screen = (await exec("hc", ["read", wait.terminal, "--lines", "80"]).catch(() => null))?.stdout ?? "";
  const open = run.tasks
    .filter((t) => t.n !== task.n && !isFinished(run, t))
    .map((t) => `${t.n}: ${t.title} [${t.state}${t.step ? `, ${t.step}` : ""}]`);
  const waitRule = task.step === "write" ? "" : "Not in this step: the task has a PR already, so do not choose `wait`.";

  return orchestrate("run-stopped", {
    n: String(task.n), title: task.title, step: task.step ?? "", file: wait.file, body: task.body || "(no text)",
    open: open.join("\n") || "(none)", screen: screen.trim(), base: run.base ?? "main", waitRule,
  }, run.cwd, [run.dir], run.orchestrator ?? ORCHESTRATOR);
}

/** The orchestrator's `waitsFor` as task fields, or null when it names no open task to wait for. */
function waitsOf(run, task, waitsFor) {
  if (task.step !== "write") return null;
  if (waitsFor === "all") return { after: "all" };

  const open = new Set(run.tasks.filter((t) => t.n !== task.n && !isFinished(run, t)).map((t) => t.n));
  const ids = (Array.isArray(waitsFor) ? waitsFor : []).map(Number).filter((n) => open.has(n));
  if (ids.length === 0) return null;
  return { waitsFor: [...new Set([...(task.waitsFor ?? []), ...ids])] };
}

const REFUSALS = [
  [/content can.t be shown|take extra care with some cybersecurity/i, "the model provider's safety filter blocked it."],
  [/usage policy|violat\w* (our|the) (usage )?polic/i, "the model provider's usage policy blocked it."],
];

async function refused(terminal) {
  const screen = (await exec("hc", ["read", terminal, "--lines", "30"]).catch(() => null))?.stdout ?? "";
  return REFUSALS.find(([pattern]) => pattern.test(screen))?.[1] ?? null;
}

// An agent can end its turn while a background shell runs, such as a long test, and go on when it ends.
// Claude shows "· 1 shell" in its footer then.
// Only the footer form "· 1 shell": a turn summary such as "ran 5 shell commands" is no running job.
const SHELL_FOOTER = /·\s*\d+ (shells?|background tasks?)\b(?! command)/;

const footerOf = async (terminal) => (await exec("hc", ["read", terminal, "--lines", "8"]).catch(() => null))?.stdout ?? "";

async function backgroundWork(terminal) {
  return SHELL_FOOTER.test(await footerOf(terminal));
}

// Claude reports "working" while a background shell runs, also at an empty prompt after its turn.
// A turn in progress shows "esc to interrupt" in the footer.
async function waitsOnShell(terminal) {
  const screen = await footerOf(terminal);
  const inTurn = /esc to interrupt/.test(screen);
  return SHELL_FOOTER.test(screen) && !inTurn;
}

async function advance(run, task) {
  if (task.step === "write") {
    let out = await readJson(fileOf(run, task, "write.json"), run.machine);
    if (task.accept) {
      endAcceptance(run, task, out);
      return;
    }
    // A clean-up that removed less still ends: the files only use disk space.
    if (task.clean) {
      const now = Date.now();
      updateTask(run.id, task.n, { state: "approved", step: null, wait: null, merged: now, finished: now });
      log(run, task, "clean", String(out?.summary ?? "The test files of the run are removed."));
      return;
    }
    if (task.checkpoint && out?.passed && !out.pr) {
      const now = Date.now();
      updateTask(run.id, task.n, { state: "approved", step: null, wait: null, verified: true, merged: now, finished: now });
      log(run, task, "tests", String(out.summary ?? "The full test set passed."));
      return;
    }
    // The author can still be writing the file.
    if (!out?.pr) {
      await exec("sleep", ["3"]);
      out = await readJson(fileOf(run, task, "write.json"), run.machine);
    }
    if (!out?.pr) {
      needYou(run, task, "stalled", "The author wrote no PR number.");
      return;
    }
    updateTask(run.id, task.n, { pr: out.pr, branch: out.branch, wait: null });
    log(run, task, "write", `Draft PR #${out.pr}`);
    await startReview(run, { ...task, pr: out.pr, branch: out.branch }, 1);
    return;
  }

  if (task.step === "review") {
    const review = await readJson(fileOf(run, task, `r${task.round}.json`), run.machine);
    const open = (review?.findings ?? []).filter((f) => f.status !== "fixed" && f.status !== "accepted").length;
    log(run, task, "review", `Round ${task.round}: ${open} open findings`);
    updateTask(run.id, task.n, { step: "decide", wait: null });
    return;
  }

  if (task.step === "verify") {
    const out = await readJson(fileOf(run, task, "verify.json"), run.machine);
    const summary = String(out?.summary ?? "The author wrote no summary.");
    log(run, task, "tests", summary);

    if (out?.passed) {
      updateTask(run.id, task.n, { verified: true, wait: null });
      await approve(runById(run.id), { ...task, verified: true }, task.approval ?? summary);
    } else {
      const what = run.checkEvery ? "The tests failed" : "The full test set failed";
      needYou(run, task, "tests", `${what}: ${summary}`);
    }
    return;
  }

  if (task.step === "fix") {
    const reply = await readJson(fileOf(run, task, `r${task.round}-reply.json`), run.machine);
    const fixed = (reply?.findings ?? []).filter((f) => f.action === "fixed").length;
    const rejected = (reply?.findings ?? []).filter((f) => f.action === "rejected").length;
    log(run, task, "fix", `${fixed} fixed, ${rejected} rejected`);
    if (task.lastFix) {
      await approve(run, task, `The author answered the minor findings (${fixed} fixed, ${rejected} rejected), with no new review.`);
      return;
    }
    await startReview(run, task, task.round + 1);
  }
}

// --- The person's decisions ---------------------------------------------------------------

/** Applies the person's answer to a task that needs them. */
export async function resolve(run, task, action, note = "") {
  const findings = task.needs?.findings ?? [];
  const resume = { state: "active", needs: null };

  if (action === "skip") {
    updateTask(run.id, task.n, { state: "skipped", step: null, needs: null, outbox: null, wait: null });
    log(run, task, "you", "Skipped");
    return;
  }

  // A failed merge: the task is approved again, and the scheduler merges it on its next pass.
  if (action === "merge") {
    updateTask(run.id, task.n, { state: "approved", needs: null });
    log(run, task, "you", "Merge again");
    return;
  }
  if (action === "merged") {
    updateTask(run.id, task.n, { state: "approved", needs: null, merged: Date.now() });
    log(run, task, "you", "You merged the PR");
    return;
  }
  if (action === "leave") {
    updateTask(run.id, task.n, { state: "approved", needs: null, mergeLeft: true });
    log(run, task, "you", "The PR stays open");
    return;
  }

  // A new task closes the gaps of the plan, and the acceptance check waits for it.
  if (action === "gaps") {
    const gaps = task.needs?.gaps ?? [];
    const n = Math.max(...run.tasks.map((t) => t.n)) + 1;
    const body = ["The acceptance check of the plan found these criteria do not hold on the base branch:", "", ...gaps.map((g) => `- ${g.id}: ${g.text}\n  The check saw: ${g.evidence}`)].join("\n");
    const fixTask = {
      n, title: "Close the gaps of the plan", body, criteria: gaps.map((g) => g.text), effort: "standard", after: null, waitsFor: [],
      state: "queued", step: null, round: 0, maxRounds: PRESETS.standard.rounds, history: [],
    };
    updateRun(run.id, (r) => ({ tasks: [...r.tasks, fixTask] }));
    updateTask(run.id, task.n, { state: "skipped", step: null, needs: null, wait: null, outbox: null, gapsTask: n });
    log(run, task, "you", `Task ${n} closes the gaps: ${gaps.map((g) => g.id).join(", ")}`);
    return;
  }

  if (action === "fix") {
    updateTask(run.id, task.n, { ...resume, step: "verify-wait", fixAll: task.needs?.summary ?? "it failed." });
    log(run, task, "you", "Fix the failures");
    return;
  }

  if (action === "force") {
    updateTask(run.id, task.n, { state: "active", needs: null, verified: true });
    log(run, task, "you", "Merge without a passed test set");
    await approve(runById(run.id), { ...task, verified: true }, task.approval ?? "You approved the merge.");
    return;
  }

  // A new reviewer takes the round over: one more of the drove's reviewer, or Claude for this task only.
  if (action === "new-reviewer" || action === "claude-reviewer") {
    const swap = action === "claude-reviewer" ? await claudeReviewer(run) : task.reviewerSwap ?? null;
    updateTask(run.id, task.n, { ...resume, reviewerSwap: swap });
    const fresh = runById(run.id).tasks.find((t) => t.n === task.n);
    await startReview(runById(run.id), fresh, fresh.round, true);
    log(run, task, "you", action === "claude-reviewer" ? `${swap.label} reviews this task` : "A new reviewer takes the round over");
    return;
  }

  if (action === "retry") {
    if (task.slot > 1) await ensureSlot(run, task.slot);
    updateTask(run.id, task.n, resume);
    const fresh = runById(run.id).tasks.find((t) => t.n === task.n);
    if (fresh.step === "verify") updateTask(run.id, task.n, { step: "verify-wait" });
    else if (fresh.step === "write") {
      // The author can finish after the check: then its PR goes on to review, and the task does not start again.
      const written = await readJson(fileOf(run, fresh, "write.json"), run.machine);
      if (written?.pr) await advance(runById(run.id), fresh);
      else await startTask(runById(run.id), fresh);
    }
    else if (fresh.step === "review") await startReview(runById(run.id), fresh, fresh.round);
    else if (fresh.step === "fix") await startFix(runById(run.id), fresh, fresh.decision?.blocking ?? []);
    else updateTask(run.id, task.n, { step: "decide" });
    return;
  }

  // The fix needs one more review to check it.
  const extra = { ...resume, maxRounds: Math.max(task.maxRounds, task.round + 1) };

  if (action === "reviewer") {
    updateTask(run.id, task.n, extra);
    log(run, task, "you", `The reviewer is right: ${findings.join(", ")}`);
    await startFix(run, { ...task, ...extra }, findings, note || "the reviewer is right, fix these findings");
    return;
  }

  if (action === "author") {
    const others = (task.decision?.blocking ?? []).filter((id) => !findings.includes(id));
    log(run, task, "you", `The author is right: ${findings.join(", ")}`);
    if (others.length === 0) {
      updateTask(run.id, task.n, resume);
      await approve(runById(run.id), task, "You decided for the author.");
      return;
    }
    updateTask(run.id, task.n, extra);
    await startFix(run, { ...task, ...extra }, others, note || `drop ${findings.join(", ")}: the author is right`);
    return;
  }

  if (action === "more" || action === "steer") {
    const withNote = action === "steer" ? task.needs?.note ?? "" : note;
    updateTask(run.id, task.n, extra);
    log(run, task, "you", action === "steer" ? "One more round with the orchestrator's note" : "One more round");
    await startFix(run, { ...task, ...extra }, task.decision?.blocking ?? findings, withNote);
  }
}

/** A new run in the author's tab. */
export function makeRun({ source, author, authorArgv = null, authorAgent, reviewer, orchestrator = ORCHESTRATOR, title = null, plan, goal = "", acceptance = [], tasks, base, parallel = DEFAULT_PARALLEL, verifyLimit = null, checkEvery = null, merge = "squash" }) {
  const id = Date.now().toString(36);
  return {
    id,
    created: Date.now(),
    status: "running",
    machine: source.machine,
    cwd: source.cwd,
    space: source.space,
    tab: source.tab,
    tabName: source.tabName,
    author,
    authorArgv,
    authorAgent,
    reviewer,
    orchestrator,
    title,
    plan,
    goal,
    acceptance,
    base,
    stack: true,
    parallel,
    verifyLimit,
    checkEvery,
    merge,
    slots: [{ k: 1, author, tab: source.tab, cwd: source.cwd, worktree: null }],
    dir: `${DIR}/run-${id}`,
    tasks: tasks.map((t) => ({
      ...t,
      state: "queued",
      step: null,
      round: 0,
      maxRounds: PRESETS[t.effort].rounds,
      history: [],
    })),
  };
}

// --- Slots: authors in worktrees, for tasks in parallel -------------------------------------

// The worktree shares the main checkout's installed packages and its local agent notes, which git does not copy. A "node_modules/" ignore rule does not
// match a symlink, so the shared exclude file gets a rule without the slash.
const ADD_WORKTREE = `set -e
root=$1; wt=$2; base=$3
if [ -e "$wt/.git" ]; then
  git -C "$wt" switch --quiet --detach "$base"
else
  mkdir -p "$(dirname "$wt")"
  git -C "$root" worktree add --quiet --detach "$wt" "$base"
fi
exclude="$(git -C "$root" rev-parse --git-common-dir)/info/exclude"
case "$exclude" in /*) ;; *) exclude="$root/$exclude" ;; esac
mkdir -p "$(dirname "$exclude")"; touch "$exclude"
grep -qx node_modules "$exclude" || echo node_modules >> "$exclude"
for f in CLAUDE.local.md AGENTS.local.md; do
  [ -e "$root/$f" ] && [ ! -e "$wt/$f" ] && ln -s "$root/$f" "$wt/$f"
done
cd "$root"
find . -maxdepth 4 -type d -name node_modules -prune -not -path "./.git/*" | while read -r d; do
  d=\${d#./}
  [ -e "$wt/$d" ] || { mkdir -p "$wt/$(dirname "$d")"; ln -s "$root/$d" "$wt/$d"; }
done`;

async function sh(run, script, args, timeout = 120000) {
  const res = await exec("sh", ["-c", script, "sh", ...args], { cwd: run.cwd, on: run.machine, timeout });
  if (res.code !== 0) throw new Error(res.stderr.trim() || "A shell step failed");
  return res.stdout.trim();
}

// A slot author from an older version starts again between tasks, to get the current command line.
const SLOT_VERSION = 2;

/** A free slot with a live author, or a new slot while the run has room for one. */
async function freeSlot(run) {
  const busy = new Set(openTasks(run).map((t) => t.slot ?? 1));
  const free = slotsOf(run).filter((s) => !busy.has(s.k));

  // The person's checkout can hold their uncommitted work, and the agent in the run's tab stays theirs.
  const inCheckout = free.find((s) => !s.worktree);
  if (inCheckout) return openSlot(run, inCheckout.k);

  const live = free.find((s) => isLive(s.author));
  if (live && live.v !== SLOT_VERSION) return ensureSlot(run, live.k, true);
  if (live) return live;

  const closed = free.find((s) => s.worktree);
  if (closed) return ensureSlot(run, closed.k);

  if (slotsOf(run).length >= parallelOf(run)) return null;
  return openSlot(run, slotsOf(run).length + 1);
}

// The top of the checkout of the cwd, then the main checkout: the first entry of the worktree list.
const MAIN_CHECKOUT = 'top=$(git -C "$1" rev-parse --show-toplevel) && printf "%s\\n%s" "$top" "$(git -C "$1" worktree list --porcelain | sed -n "1s/^worktree //p")"';

// A slot keeps one path for each repo, so a trust prompt comes once per slot, not once per run.
async function openSlot(run, k) {
  // A drove that starts in a worktree gets its slots beside the main checkout, not in a folder of its own.
  const [top, main] = (await sh(run, MAIN_CHECKOUT, [run.cwd])).split("\n");
  const root = main || top;
  const name = root.slice(root.lastIndexOf("/") + 1);
  const folder = `${root.slice(0, root.lastIndexOf("/"))}/.herdr-worktrees`;
  const stable = `${folder}/${name}-s${k}`;
  const taken = runs().some((r) => r.id !== run.id && r.status !== "done" && slotsOf(r).some((s) => s.worktree === stable));
  const worktree = taken ? `${folder}/${name}-${run.id}-s${k}` : stable;
  const cwd = worktree + run.cwd.slice(top.length);

  await sh(run, ADD_WORKTREE, [root, worktree, run.base]);
  const slot = { k, root, worktree, cwd, author: null, tab: null };
  updateRun(run.id, (r) => ({ slots: [...slotsOf(r).filter((s) => s.k !== k), slot].sort((a, b) => a.k - b.k) }));
  return ensureSlot(runById(run.id), k);
}

/** Starts the slot's author again in its worktree when it is not live. */
async function ensureSlot(run, k, again = false) {
  const slot = slotsOf(run).find((s) => s.k === k);
  if (!again && isLive(slot.author)) return slot;

  if (slot.tab) herdrRun("tab.close", { id: slot.tab });
  const argv = await slotArgv(run, slot);
  const { tab, terminal } = await openTab(run.space, `Drove · slot ${k}`, slot.cwd, argv);
  // Each slot tab shows the Drove panel too, so the person sees the whole drove from any slot.
  const panel = await openRunPanel(run.id, terminal).catch(() => null);
  const fresh = { ...slot, tab, author: terminal, panel, v: SLOT_VERSION };
  updateRun(run.id, (r) => ({ slots: slotsOf(r).map((s) => (s.k === k ? fresh : s)) }));

  await waitReady(run, fresh);
  return fresh;
}

// The author's own command line, so a slot author has the same model and flags, but not its session.
async function slotArgv(run, slot) {
  let argv = run.authorArgv ?? await liveArgv(run.author);
  argv = withoutSession(argv?.length ? argv : [authorKind(run) === "codex" ? "codex" : "claude"]);

  const rust = await exec("test", ["-f", `${slot.root}/Cargo.toml`], { on: run.machine }).catch(() => null);
  // One target folder for all slots gives each slot the programs that another branch built last.
  return rust?.code === 0 ? ["env", `CARGO_TARGET_DIR=${slot.worktree}/target`, ...argv] : argv;
}

async function liveArgv(terminal) {
  if (!terminal) return null;

  const res = await exec("hc", ["get", terminal, "--json"], { timeout: 20000 }).catch(() => null);
  try {
    return JSON.parse(res?.stdout ?? "").foreground?.argv ?? null;
  } catch {
    return null;
  }
}

function withoutSession(argv) {
  const program = argv[0].slice(argv[0].lastIndexOf("/") + 1);
  if (program === "codex") return argv[1] === "resume" ? [argv[0], ...argv.slice(argv[2]?.startsWith("-") ? 2 : 3)] : argv;
  if (program !== "claude") return argv;

  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (["--resume", "-r", "--session-id"].includes(argv[i])) i++;
    else if (!["--continue", "-c", "--fork-session"].includes(argv[i])) out.push(argv[i]);
  }
  return out;
}

// The trust prompts of Claude and Codex, without spaces. Only the person answers them.
const TRUST_PROMPTS = ["Trustthisfolder?", "Trustandcontinue"];

async function trustPrompt(terminal) {
  const screen = (await exec("hc", ["read", terminal, "--lines", "40"]).catch(() => null))?.stdout ?? "";
  const flat = screen.replace(/\s+/g, "");
  return TRUST_PROMPTS.some((p) => flat.includes(p));
}

// An agent in a new worktree, such as a reviewer, can wait at a trust prompt. The run tells the person once.
async function askTrust(run, task) {
  if (task.outbox.asked || !(await trustPrompt(task.outbox.terminal))) return;

  updateTask(run.id, task.n, { outbox: { ...task.outbox, asked: true } });
  notify({
    title: `Drove: task ${task.n} waits at a trust prompt`,
    body: `Answer the prompt in the agent pane of task ${task.n}. The drove made its worktree from your repo.`,
    level: "warning",
    action: { name: "review.showrun" },
  });
}

// A new folder can show a trust prompt. Only the person answers it: the run asks once and waits.
async function waitReady(run, slot) {
  const until = Date.now() + READY_TIMEOUT_MS;
  let asked = false;

  while (Date.now() < until) {
    await exec("sleep", ["2"]);
    const trust = await trustPrompt(slot.author);

    if (trust && !asked) {
      asked = true;
      notify({
        title: `Drove: slot ${slot.k} asks to trust its worktree`,
        body: `Answer the prompt in the tab "Drove · slot ${slot.k}". The drove made ${slot.worktree} from your repo.`,
        level: "warning",
      });
    }
    if (!trust && statusOf(slot.author) === "idle") return;
  }
  throw new Error(`The slot ${slot.k} agent did not get ready.`);
}

/** Closes the slot tabs and removes their worktrees. The PRs keep the work. */
export async function closeSlots(run) {
  closeSlotTabs(run);
  await removeSlotWorktrees(run);
}

/** Closes the tab of each slot in a worktree. A tab that the person closed already is no error. */
export function closeSlotTabs(run) {
  for (const slot of slotsOf(run).filter((s) => s.worktree && s.tab)) {
    try {
      Promise.resolve(herdrRun("tab.close", { id: slot.tab })).catch(() => {});
    } catch {
      // The tab is closed already.
    }
  }
}

// One shell removes all worktrees: a worktree with a large build folder takes minutes to remove,
// and a slow one must not keep the others.
const REMOVE_WORKTREES = 'while [ $# -gt 1 ]; do git -C "$1" worktree remove --force "$2" || true; rmdir "$(dirname "$2")" 2>/dev/null || true; shift 2; done';

export async function removeSlotWorktrees(run) {
  // A drove can start in a slot folder of another drove: that folder stays while the other drove is open.
  const others = runs().filter((r) => r.id !== run.id && r.status !== "done");
  const used = others.flatMap((r) => [r.cwd, ...slotsOf(r).flatMap((s) => [s.root, s.cwd])]).filter(Boolean);
  const inUse = (worktree) => used.some((path) => path === worktree || path.startsWith(`${worktree}/`));

  const pairs = slotsOf(run).filter((s) => s.worktree && !inUse(s.worktree)).flatMap((s) => [s.root, s.worktree]);
  if (pairs.length === 0) return;

  await sh(run, REMOVE_WORKTREES, pairs, 15 * 60000)
    .catch((e) => notify({ title: "Drove: a worktree stays", body: String(e?.message ?? e), level: "warning" }));
}

