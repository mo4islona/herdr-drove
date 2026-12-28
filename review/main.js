import { View, div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { theme, props, run, openOverlay, notify, nextCommand, checking, spaces, readTextFile, layout, panes as panesNow } from "herdr";
import { jobs, saveJobs, updateJob, dropJob, currentSource } from "./jobs.js";
import { phase, migrate, isLive, statusOf, tabOf, turnAfterSend, pending } from "./state.js";
import { Launch } from "./launch.js";
import { Result } from "./result.js";
import { reReview, sendText, openRunPanel, openRunTab } from "./start.js";
import { runs, runById, tickTask, schedule, failTask, openTasks, updateRun, drafts, draftOf, runSplit } from "./run.js";
import { RunPanel } from "./panel.js";
import { NewRun } from "./newrun.js";
import { Reviews } from "./reviews.js";
import { Decision } from "./decision.js";

const NOTES = {
  ready: (job) => ({
    title: job.round > 1 ? `Re-review ready (round ${job.round})` : "Review ready",
    body: `${job.reviewer.label} reviewed “${job.source.tabName}”. Click to approve it.`,
    level: "success",
    action: { name: "review.result" },
  }),
  fixed: (job) => ({
    title: "The author stopped",
    body: `The author on “${job.source.tabName}” stopped. Click to send it to ${job.reviewer.label} again.`,
    level: "info",
    action: { name: "review.rereview" },
  }),
  stalled: (job) => ({
    title: "No review",
    body: `${job.reviewer.label} stopped without a review file. Open its pane to see why.`,
    level: "warning",
  }),
};

const POLL_MS = 3000;
const PILL_GAP = 6;
const GRACE_MS = 15000;
const LATE_MS = 20000;

// The order in which one tab's jobs claim the button.
const ORDER = ["ready", "fixed", "blocked", "stalled", "starting", "reviewing", "fixing"];

const shownTab = () => spaces().find((s) => s.active)?.tabs.find((x) => x.active)?.id;

// The tab bar button. Only this copy lives all the time, so it also keeps the job facts up to date.
// It computes each job's phase from live data at render (see state.js), so it cannot show a stale phase.
class Button {
  init(cx) {
    this.written = new Set();
    this.sending = new Map();
    this.ticking = new Set();
    this.splitting = new Set();
    if (checking()) return;

    const saved = jobs();
    const migrated = saved.map((j) => migrate(j) ?? j);
    if (migrated.some((j, i) => j !== saved[i])) saveJobs(migrated);

    this.startPolling(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "start") this.openLaunch();
        if (command === "result") this.openResult(this.pick("ready"));
        if (command === "rereview") this.reReview(this.pick("fixed") ?? this.pick("fixing"));
        if (command === "run") this.openNewRun();
        if (command === "showrun") this.showRun(this.runOfTab() ?? runs().find((r) => openTasks(r).some((t) => t.state === "needs")));
        cx.notify();
      }
    });
  }

  phaseOf(job) {
    return phase(job, this.written.has(job.file));
  }

  // The job of the shown tab comes first.
  pick(wanted) {
    const tab = shownTab();
    const matches = jobs().filter((j) => this.phaseOf(j) === wanted);
    return matches.find((j) => tabOf(j.source.terminal, j.source.tab) === tab) ?? matches[0];
  }

  startPolling(cx) {
    this.timer?.cancel();
    this.poll(cx);
    this.timer = cx.timer.every(POLL_MS, (cx) => this.poll(cx));
  }

  poll(cx) {
    this.polledAt = Date.now();
    for (const job of jobs()) this.track(job);
    for (const run of runs()) this.tickRun(run, cx);
    for (const [tab, draft] of Object.entries(drafts())) this.split(tab, draft, cx);

    // A file read that never answers must not stop the checks for good.
    const busy = Date.now() - (this.checkingSince ?? 0) < LATE_MS;
    if (busy) return;

    const started = Date.now();
    this.checkingSince = started;
    cx.spawn(async (cx) => {
      try {
        await this.checkFiles();
        this.announce();
      } finally {
        if (this.checkingSince === started) this.checkingSince = null;
      }
      cx.notify();
    });
  }

  // A review lives as long as its reviewer terminal.
  // terminals() can lag behind a new split, so a new job gets a grace period.
  track(job) {
    const young = Date.now() - (job.created ?? 0) < GRACE_MS;
    if (!isLive(job.terminal)) {
      if (!young) dropJob(job.id);
      return;
    }

    const wait = pending(job);
    if (!wait || !isLive(wait.terminal)) return;

    // The agent works, so the text arrived, also if `hc send` never answered.
    if (statusOf(wait.terminal) === "working") {
      updateJob(job.id, { [wait.field]: null });
      return;
    }

    this.sendPending(job);
  }

  // The text is late: the agent is idle, and no send went through in time.
  late(job) {
    const wait = pending(job);
    if (!wait) return false;

    const since = this.sending.get(`${job.id}:${wait.field}`) ?? wait.since ?? 0;
    return statusOf(wait.terminal) === "idle" && Date.now() - since > LATE_MS;
  }

  // A new split agent gets its text once it reports idle, also after a startup dialog that the person answers.
  // `force` sends again while an earlier send has not answered.
  sendPending(job, force = false) {
    const wait = pending(job);
    if (!wait || statusOf(wait.terminal) !== "idle") return;

    const key = `${job.id}:${wait.field}`;
    if (this.sending.has(key) && !force) return;

    this.sending.set(key, Date.now());
    updateJob(job.id, { [wait.turnField]: turnAfterSend(wait.terminal) });
    const who = wait.field === "task" ? "The reviewer did not get the prompt" : "The author did not get the review";
    sendText(wait.terminal, job[wait.field], job.file)
      .then(() => {
        updateJob(job.id, { [wait.field]: null });
        this.sending.delete(key);
      })
      // The entry stays, so the poll does not retry; the button offers "Send prompt" when late.
      .catch((e) => notify({ title: who, body: String(e?.message ?? e), level: "error" }));
  }

  // One tick per task at a time, and one scheduler per run: an orchestrator call of one task must not hold the others.
  tickRun(run, cx) {
    if (run.status !== "running") return;

    for (const task of run.tasks.filter((t) => t.state === "active")) {
      this.once(`${run.id}:${task.n}`, cx, () => tickTask(runById(run.id), task.n),
        (error) => failTask(runById(run.id), task.n, error));
    }
    this.once(`${run.id}:schedule`, cx, () => schedule(runById(run.id)), (error) => {
      updateRun(run.id, { status: "paused" });
      notify({ title: "Drove paused: a task did not start", body: error, level: "error", action: { name: "review.showrun" } });
    });
  }

  once(key, cx, step, fail) {
    if (this.ticking.has(key)) return;

    this.ticking.add(key);
    cx.spawn(async (cx) => {
      try {
        await step();
      } catch (e) {
        fail(String(e?.message ?? e));
      } finally {
        this.ticking.delete(key);
      }
      cx.notify();
    });
  }

  // "splitting" without a task here: the app restarted during a split, so it starts again.
  split(tab, draft, cx) {
    const wanted = draft.status === "requested" || draft.status === "splitting";
    if (!wanted || this.splitting.has(tab)) return;

    this.splitting.add(tab);
    cx.spawn(async (cx) => {
      try {
        await runSplit(tab);
      } finally {
        this.splitting.delete(tab);
      }
      cx.notify();
    });
  }

  runOfTab() {
    const tab = shownTab();
    const inTab = (r) => tabOf(r.author, r.tab) === tab || (r.slots ?? []).some((s) => s.tab === tab);
    return runs().find((r) => r.status !== "stopped" && inTab(r));
  }

  // Not `run`: that name is the herdr command function.
  showRun(drove) {
    if (!drove) return;

    const panel = panesNow().find((p) => p.pane === drove.panel);
    if (panel) {
      run("tab.select", { id: panel.tab });
      run("pane.focus", { pane: panel.pane });
      return;
    }
    const reopen = drove.author
      ? openRunPanel(drove.id, drove.author).then((pane) => ({ panel: pane }))
      : openRunTab(drove.space, drove.id);
    reopen
      .then((patch) => updateRun(drove.id, patch))
      .catch((e) => notify({ title: "The Drove panel did not open", body: String(e?.message ?? e), level: "error" }));
  }

  // A draft keeps the source it started with, so the dialog opens on the same tab and plan.
  openNewRun() {
    const source = draftOf(shownTab())?.source ?? currentSource();
    if (!source) return;
    openOverlay({ mod: "review", kind: "dialog", modal: true, width: 1080, height: 780, props: { view: "newrun", source } });
  }

  // A partial file can exist while the reviewer still works; phase() checks that.
  async checkFiles() {
    const waiting = jobs().filter((j) => j.handedTurn === null && !j.task && !this.written.has(j.file));

    for (const job of waiting) {
      const text = await readTextFile(job.file, { on: job.machine }).catch(() => null);
      if (text) this.written.add(job.file);
    }
  }

  // `notified` is saved, so a restart does not announce the same phase again.
  announce() {
    for (const job of jobs()) {
      const current = this.phaseOf(job);
      const note = NOTES[current];
      const key = `${current}:${job.round}`;
      if (!note || job.notified === key) continue;

      updateJob(job.id, { notified: key });
      notify(note(job));
    }
  }

  // A double click sends the job of the last render twice, so the phase is read again here.
  reReview(job) {
    const current = job && jobs().find((j) => j.id === job.id);
    const due = current && ["fixed", "fixing"].includes(this.phaseOf(current));
    if (!due) return;

    reReview(current).catch((e) => notify({ title: "Re-review failed", body: String(e?.message ?? e), level: "error" }));
  }

  showAgent(terminal, tab) {
    run("tab.select", { id: tabOf(terminal, tab) });
    run("pane.focus", { terminal });
  }

  showReviewer(job) {
    this.showAgent(job.terminal, job.tab);
  }

  openLaunch() {
    const source = currentSource();
    if (!source) return;
    openOverlay({ mod: "review", kind: "dialog", modal: true, width: 640, height: 700, props: { view: "launch", source } });
  }

  openResult(job) {
    if (!job) return;
    openOverlay({ mod: "review", kind: "dialog", modal: true, width: 760, height: 680, props: { view: "result", id: job.id } });
  }

  runButton(run, spinner, t) {
    const open = openTasks(run);
    const task = open[0];
    const done = run.tasks.filter((x) => x.state === "approved" || x.state === "skipped").length;
    const total = run.tasks.length;
    const action = () => this.showRun(run);
    const logo = () => svg("mods/review/icons/drove.svg").size(14);
    const working = h_flex().gap(5).items_center().child(logo()).child(spinner);

    if (open.some((x) => x.state === "needs")) return { text: `${done} of ${total} done · Needs you`, icon: logo(), action, accent: true };
    if (run.status === "paused") return { text: `${done} of ${total} done · Paused`, icon: logo(), action, accent: false };
    if (run.status === "done") return { text: `Drove done · ${done} of ${total}`, icon: logo().text_color(t.done), action, accent: false };

    if (open.length > 1) return { text: `${open.length} tasks in work · ${done} of ${total} done`, icon: working, iconWidth: 31, action, accent: false };

    const step = task?.round > 0 ? `Round ${task.round}` : "Writing";
    return { text: task ? `Task ${task.n} of ${total} · ${step}` : "Drove starts", icon: working, iconWidth: 31, action, accent: false };
  }

  // The block takes only the width of the button. Its size reports the block, not the button, so the width comes from the text.
  fitBlock(buttons, cx) {
    if (checking()) return;

    const pills = buttons.reduce((sum, b) => sum + 16 + b.iconWidth + 5 + textWidth(b.text), 0);
    const px = Math.ceil(pills + PILL_GAP * (buttons.length - 1) + 10 + 4);
    if (px === this.blockPx) return;

    this.blockPx = px;
    const id = blockId(layout(), "review");
    if (id) cx.spawn(async () => run("layout.resize", { id, px }));
  }

  render(cx) {
    const t = theme();
    const stale = Date.now() - (this.polledAt ?? 0) > POLL_MS * 3;
    if (stale && !checking()) this.startPolling(cx);

    const tab = shownTab();
    const mine = jobs()
      .filter((j) => tabOf(j.terminal, j.tab) === tab || tabOf(j.source.terminal, j.source.tab) === tab)
      .map((job) => ({ job, phase: this.phaseOf(job) }));
    const { job, phase: current } = ORDER.map((p) => mine.find((x) => x.phase === p)).find(Boolean) ?? {};
    const round = job?.round > 1 ? ` r${job.round}` : "";
    const spinner = svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900);

    let text = "Review";
    let icon = svg("mods/workspace-chrome/circle-check.svg").size(14);
    let action = () => this.openLaunch();
    let accent = false;

    if (current === "ready") {
      text = "Send review";
      accent = true;
      action = () => this.openResult(job);
    } else if (current === "fixed") {
      text = "Re-review";
      accent = true;
      action = () => this.reReview(job);
    } else if (current === "blocked" || current === "stalled") {
      text = current === "blocked" ? "Reviewer asks" : "No review";
      icon = svg("mods/workspace-chrome/circle-check.svg").size(14).text_color(t.blocked);
      action = () => this.showReviewer(job);
    } else if (current === "starting" && this.late(job)) {
      text = "Send prompt";
      accent = true;
      action = () => this.sendPending(job, true);
    } else if (current === "starting" && job.handback) {
      text = "Starting author";
      icon = spinner;
      action = () => this.showAgent(job.source.terminal, job.source.tab);
    } else if (current === "starting" || current === "reviewing") {
      text = current === "starting" ? `Starting${round}` : `Reviewing${round}`;
      icon = spinner;
      action = () => this.showReviewer(job);
    } else if (current === "fixing") {
      // The author still works; a click starts the re-review at once.
      text = "Re-review";
      icon = spinner;
      action = () => this.reReview(job);
    }

    const tabRun = this.runOfTab();
    const draftButton = this.draftButton(draftOf(tab), t);
    let iconWidth = 14;
    if (tabRun) ({ text, icon, action, accent, iconWidth = 14 } = this.runButton(tabRun, spinner, t));
    else if (draftButton) ({ text, icon, action, accent } = draftButton);

    // A tab with a drove can also have a draft of the next one; it gets its own pill, so it stays reachable.
    const buttons = [tabRun ? draftButton : null, { text, icon, action, accent, iconWidth }].filter(Boolean);
    this.fitBlock(buttons, cx);

    return h_flex().size_full().pr(10).gap(PILL_GAP).items_center().justify_end().bg(t.chrome).border_b(1).border_color(t.border)
      .children(buttons.map((b, i) => this.pill(`review-button-${i}`, b, t)));
  }

  draftButton(draft, t) {
    const action = () => this.openNewRun();
    if (draft?.status === "requested" || draft?.status === "splitting") {
      const spinner = svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900);
      return { text: "Splitting the plan", icon: spinner, action, accent: false, iconWidth: 14 };
    }
    if (draft?.status === "ready") {
      return { text: "Plan ready", icon: svg("mods/review/icons/drove.svg").size(14), action, accent: true, iconWidth: 14 };
    }
    return null;
  }

  pill(id, { text, icon, action, accent }, t) {
    const stop = (_e, cx) => cx.stop_propagation();
    return h_flex().id(id).h(26).px(8).gap(5).flex_none().items_center().rounded(6).text_size(12)
      .bg(accent ? t.accent : t.chrome).text_color(accent ? t.accent_foreground : t.muted)
      .hover((s) => s.bg(accent ? t.accent : t.hover).text_color(accent ? t.accent_foreground : t.foreground))
      .on_mouse_down("left", stop).on_click(action)
      .child(icon).child(text);
  }
}

const VIEWS = { launch: Launch, result: Result, run: RunPanel, newrun: NewRun, reviews: Reviews, decision: Decision };

export default class Review extends View {
  init(_props, cx) {
    const Kind = VIEWS[props()?.view] ?? Button;
    this.view = new Kind();
    this.view.init(cx);
  }

  render(cx) {
    return this.view.render(cx);
  }
}

function blockId(node, mod) {
  if (!node || typeof node !== "object") return null;
  if (node.type === "block" && node.content?.mod === mod) return node.id;
  for (const child of node.children ?? node.root?.children ?? []) {
    const id = blockId(child, mod);
    if (id) return id;
  }
  return node.root ? blockId(node.root, mod) : null;
}

// Approximate widths of the 12 px UI font, by class of character.
const NARROW = new Set("iljtfrI.,:;'!|· ()");
const WIDE = new Set("mwMW");

function textWidth(text) {
  let width = 0;
  for (const c of text) {
    if (NARROW.has(c)) width += 3.4;
    else if (WIDE.has(c)) width += 9.2;
    else if (c >= "A" && c <= "Z") width += 7.6;
    else width += 6.4;
  }
  return width;
}
