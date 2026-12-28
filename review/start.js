import { exec, run, panes, spaces } from "herdr";
import { turnAfterSend, tabOf } from "./state.js";
import { DIR, updateJob, template, targetVars } from "./jobs.js";

// `herdr-app do` answers with the new ids; run() in a mod answers nothing.
async function herdrDo(args) {
  const res = await exec("herdr-app", ["do", ...args]);
  const out = JSON.parse(res.stdout || "{}");
  if (res.code !== 0 || out.error) throw new Error(out.error ?? (res.stderr.trim() || `${args[0]} failed`));

  return out;
}

const SEND_TIMEOUT_MS = 120000;
const SEND_TRIES = 10;
const CHECKS = 4;

// `hc send` waits while the agent is busy or a person has a draft, and it can type the text
// after its caller gave up. So on an error, the screen decides: the text names `marker`
// (a review file path), and a TUI can wrap it, so the check ignores whitespace.
export async function sendText(terminal, text, marker) {
  let res;
  for (let i = 0; i < SEND_TRIES; i++) {
    res = await exec("hc", ["send", terminal, text], { timeout: SEND_TIMEOUT_MS })
      .catch((e) => ({ code: -1, stdout: "", stderr: String(e?.message ?? e) }));
    if (res.code === 0) return;

    // A new agent reports idle before its screen settles. hc then types nothing, so a retry is safe.
    const typedNothing = sendError(res)?.kind === "unavailable";
    if (!typedNothing) break;
    await exec("sleep", ["2"]);
  }

  for (let i = 0; i < CHECKS; i++) {
    const screen = await exec("hc", ["read", terminal]).catch(() => null);
    if (screen?.stdout.replace(/\s+/g, "").includes(marker)) return;
    await exec("sleep", ["2"]);
  }

  const message = sendError(res)?.message ?? (res.stderr.trim() || "hc send failed");
  throw new Error(`${message}. Check the agent pane before you send again.`);
}

// hc writes its error as JSON to stderr.
function sendError(res) {
  for (const out of [res.stderr, res.stdout]) {
    try {
      const error = JSON.parse(out).error;
      if (error) return error;
    } catch {}
  }

  return null;
}

export async function startAgent(src, name, argv, task) {
  return herdrDo([
    "tab.new",
    "--name", name,
    "--space", src.space,
    "--folder", src.cwd,
    "--argv", JSON.stringify(argv),
    "--task", task,
    "--focus", "false",
  ]);
}

const shownTab = () => spaces().find((s) => s.active)?.tabs.find((t) => t.active)?.id;

/** Splits `pane` with a new agent and names the new pane. Answers the new terminal. */
/** A background tab with an agent in `folder`. Answers the new tab and terminal. */
export async function openTab(space, name, folder, argv) {
  const out = await herdrDo(["tab.new", "--space", space, "--name", name, "--folder", folder, "--argv", JSON.stringify(argv), "--focus", "false"]);
  return { tab: out.tab, terminal: out.terminal };
}

export async function splitPane(pane, direction, name, argv) {
  const out = await herdrDo(["pane.split", "--pane", pane.pane, "--direction", direction, "--argv", JSON.stringify(argv)]);
  run("pane.rename", { pane: out.pane, name });

  return out.terminal;
}

// The reviewer opens on the right of the source pane, so the person can watch it.
// pane.split takes no task: the Button sends `task` when the agent reports idle.
// With the source tab gone, it falls back to a background tab, which takes the task at once.
export async function openReviewer(src, name, argv, task) {
  const inTab = panes().filter((p) => p.tab === src.tab);
  const author = src.terminal && inTab.find((p) => p.terminal === src.terminal);
  const pane = author ?? inTab.find((p) => p.focused) ?? inTab[0];

  if (!pane) {
    const out = await startAgent(src, name, argv, task);
    return { terminal: out.terminal, tab: out.tab, task: null, reviewTurn: 0 };
  }

  const terminal = await splitPane(pane, "right", name, argv);

  // The split takes the focus; give it back while the person looks at this tab.
  if (shownTab() === pane.tab) run("pane.focus", { pane: pane.pane });

  return { terminal, tab: pane.tab, task, reviewTurn: 0 };
}

// A cold start: the new author opens under the source pane, left of the reviewer.
// Like the reviewer, it gets `handback` from the Button when it reports idle.
export async function openAuthor(job, name, argv, handback) {
  const tab = tabOf(job.terminal, job.tab);
  const inTab = panes().filter((p) => p.tab === tab && p.terminal !== job.terminal);
  const pane = inTab.find((p) => p.focused) ?? inTab[0];

  if (!pane) {
    const out = await startAgent(job.source, name, argv, handback);
    return { terminal: out.terminal, tab: out.tab, tabName: name, handback: null };
  }

  const terminal = await splitPane(pane, "down", name, argv);
  return { terminal, tab, tabName: job.source.tabName, handback };
}

// The next round goes to the same reviewer, which still knows its findings.
export async function reReview(job) {
  const round = job.round + 1;
  const file = `${DIR}/${job.id}-r${round}.md`;
  // The author applied the fixes in this folder, so the PR branch is checked out here now.
  const pr = job.pr && { ...job.pr, current: true };
  const before = { round: job.round, file: job.file, reviewTurn: job.reviewTurn, handedTurn: job.handedTurn, notified: job.notified };

  // Record the round before the send: the button leaves "Re-review" at once, so a second click sends nothing.
  updateJob(job.id, { round, file, reviewTurn: turnAfterSend(job.terminal), handedTurn: null, notified: null });

  try {
    const text = await template("rereview", { previous: job.file, file, ...targetVars(pr) });
    await sendText(job.terminal, text, file);
  } catch (e) {
    updateJob(job.id, before);
    throw e;
  }
}

/** Opens a tab whose only pane is the run panel, for a drove with no agent of the person. */
export async function openRunTab(space, id) {
  const props = JSON.stringify({ view: "run", id });
  const out = await herdrDo(["tab.new", "--space", space, "--name", "Drove", "--mod", "review", "--props", props, "--focus", "false"]);
  return { tab: out.tab, panel: out.pane };
}

/** Opens the run panel on the left of the author pane. */
export async function openRunPanel(id, authorTerminal) {
  const author = panes().find((p) => p.terminal === authorTerminal);
  if (!author) throw new Error("The author pane is gone");

  const props = JSON.stringify({ view: "run", id });
  const out = await herdrDo(["pane.split", "--pane", author.pane, "--direction", "right", "--mod", "review", "--props", props]);
  // A swap by direction works only in the shown tab; a slot tab opens in the background.
  run("pane.swap", { pane: out.pane, target: author.pane });
  run("pane.rename", { pane: out.pane, name: "Drove" });
  return out.pane;
}
