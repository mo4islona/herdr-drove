import { agents, terminals, panes } from "herdr";

const terminal = (address) => terminals().find((t) => t.address === address && t.state === "live");

export const isLive = (address) => Boolean(terminal(address));
export const statusOf = (address) => agents().find((a) => a.address === address)?.status ?? null;

// A pane can move to another tab, so the saved tab is only a fallback.
export const tabOf = (address, fallback) => (address ? panes().find((p) => p.terminal === address)?.tab : null) ?? fallback;

// `turn` counts finished turns. Text sent while the agent works ends the current turn first.
export function turnAfterSend(address) {
  const now = terminal(address)?.turn ?? 0;
  return statusOf(address) === "working" ? now + 1 : now;
}

// The text that waits for a new split agent to report idle: the reviewer prompt, or the review for a cold-start author.
export function pending(job) {
  if (job.task) return { field: "task", terminal: job.terminal, turnField: "reviewTurn", since: job.created };
  if (job.handback) return { field: "handback", terminal: job.source.terminal, turnField: "handedTurn", since: job.handedAt };
  return null;
}

export const turnOf = (address) => terminal(address)?.turn ?? 0;

const finishedSince = (address, turn) => turnOf(address) > turn;

// The phase comes from live data on each call, so a closed pane shows at once.
// The job keeps only facts: the prompt not yet sent, and the turn of each agent when it got its text.
// A review lives as long as its reviewer terminal.
export function phase(job, written) {
  if (!isLive(job.terminal)) return "gone";
  if (job.task) return "starting";

  if (job.handedTurn === null) {
    const reviewer = statusOf(job.terminal);
    if (reviewer === "working") return "reviewing";
    if (written) return "ready";
    if (reviewer === "blocked") return "blocked";
    return finishedSince(job.terminal, job.reviewTurn) ? "stalled" : "reviewing";
  }

  const author = job.source.terminal;
  if (!isLive(author)) return "fixed";
  if (job.handback) return "starting";
  if (statusOf(author) === "working") return "fixing";
  return finishedSince(author, job.handedTurn) ? "fixed" : "fixing";
}

// Older jobs kept a `state`, or `handedBack` and `authorWorked` flags, and no turns.
export function migrate(job) {
  if ("handedTurn" in job) return null;

  const { state, handedBack, authorWorked, reviewerWorked, ...rest } = job;
  const back = handedBack ?? (state === "fixing" || state === "fixed");
  const authorDone = Boolean(authorWorked) || state === "fixed";

  let handedTurn = null;
  if (back) handedTurn = authorDone ? -1 : turnAfterSend(job.source.terminal);

  return { ...rest, task: job.task ?? null, reviewTurn: 0, handedTurn };
}
