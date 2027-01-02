import { div, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, TextView } from "gpui-base";
import { theme, props, run as herdrRun, exec, notify, openOverlay, spaces, panes, terminalRows } from "herdr";
import { runById, updateRun, dropRun, resolve, fileOf, closeSlotTabs, removeSlotWorktrees, slotOf, depsOf, PRESETS, ORCHESTRATOR } from "./run.js";
import { tabOf, isLive } from "./state.js";
import { logo } from "./picker.js";
import { button } from "./ui.js";

const SPINNER = "mods/workspace-chrome/spinner.svg";
const CHECK = "mods/workspace-chrome/circle-check.svg";
const CLOCK = "mods/workspace-chrome/clock.svg";
const WIDTH = 440;
// After a drove tab shows, its splits take the sizes of the last drove tab the person resized.
const SYNC_MS = 3000;
const RESIZE_GAP_MS = 350;
// Pixels per column, until a resize measures it.
const CELL_PX = 6.5;
// A drag must be stored before the person switches tabs, so a panel on screen checks the splits this often.
const WATCH_MS = 400;

const shownTab = () => spaces().find((s) => s.active)?.tabs.find((x) => x.active)?.id;
const STEP_TEXT = {
  write: "Writing",
  review: "Reviewing",
  decide: "Deciding",
  fix: "Fixing",
  "verify-wait": "Tests queued",
  verify: "Verifying",
};

const NEEDS_ACTIONS = {
  dispute: [["reviewer", "Reviewer is right", true], ["author", "Author is right"], ["more", "One more round"], ["skip", "Skip"]],
  limit: [["more", "One more round", true], ["author", "Approve as is"], ["skip", "Skip"]],
  circle: [["more", "One more round", true], ["author", "Approve as is"], ["skip", "Skip"]],
  stalled: [["retry", "Send again", true], ["skip", "Skip"]],
  closed: [["retry", "Send again", true], ["skip", "Skip"]],
  tests: [["fix", "Fix the failures", true], ["retry", "Run the tests again"], ["force", "Merge anyway"], ["skip", "Skip"]],
  merge: [["merge", "Merge again", true], ["merged", "I merged it"], ["leave", "Leave it open"]],
  accept: [["gaps", "Add a task for the gaps", true], ["retry", "Check again"], ["skip", "Accept as is"]],
};

// The orchestrator's note becomes the main choice: it changes the method, where one more round repeats it.
const withNote = (actions) => [["steer", "Send with the note", true], ...actions.map(([action, text]) => [action, text])];

/** The buttons for a task that needs the person: `[action, text, primary]`. */
export function choicesOf(run, task) {
  const reviewer = task.reviewerSwap ?? run.reviewer;
  const actions = task.needs?.reason === "reviewer"
    ? [
      ["new-reviewer", `New ${reviewer.agent.name} reviewer`, true],
      ...(reviewer.agent.key === "claude" ? [] : [["claude-reviewer", "Review with Claude"]]),
      ["skip", "Skip"],
    ]
    : NEEDS_ACTIONS[task.needs?.reason] ?? NEEDS_ACTIONS.stalled;
  return task.needs?.note ? withNote(actions) : actions;
}

// The report's first line, "**Status:** ...", without the label.
const statusOf = (report) => report.match(/\*\*Status:\*\*\s*(.+)/)?.[1]?.trim() ?? "";

const HISTORY_LABEL = { steer: "Orchestrator", write: "Write", review: "Review", decision: "Decision", fix: "Fix", you: "You", approved: "Approved", tests: "Tests", merged: "Merged", arbiter: "Arbiter", conflict: "Conflict", clean: "Clean-up", accept: "Acceptance" };

// The state colors of the design: green approved, amber in work.
const APPROVED = "#6cc08b";
const WORKING = "#e5b350";

function elapsed(ms) {
  const minutes = Math.floor(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function phaseTimes(task, now = Date.now()) {
  const end = task.merged || task.finished || (task.state === "skipped" ? task.history?.at(-1)?.at : now);
  if (!task.started || !end) return null;
  const times = { write: 0, review: 0, fix: 0, tests: 0, wait: 0 };
  const labels = { write: task.checkpoint || task.accept ? "tests" : "write", review: "review", fix: "fix", verify: "tests", tests: "tests" };
  const phases = task.phases ?? [];
  let cursor = task.started;
  let active;
  const events = [...(task.history ?? []), ...phases].sort((a, b) => a.at - b.at);
  for (const e of events) {
    if (e.at < cursor || e.at > end) continue;
    const inferred = !phases.length || e.at < phases[0].at ? labels[e.kind] : null;
    times[active || inferred || "wait"] += e.at - cursor;
    cursor = e.at;
    active = labels[e.step];
  }
  times[active || (!phases.length && task.wait && labels[task.step]) || "wait"] += end - cursor;
  return times;
}

function duration(ms) {
  return ms < 60000 ? Math.floor(ms / 1000) + "s" : elapsed(ms);
}

function timer(task) {
  const times = phaseTimes(task);
  if (!times) return div();
  const labels = { write: "Writing", review: "Review", fix: "Fixes", tests: "Tests", wait: "Waiting" };
  const total = Object.values(times).reduce((sum, ms) => sum + ms, 0);
  const breakdown = Object.entries(times).filter(([, ms]) => ms > 0)
    .map(([name, ms]) => labels[name] + "   " + duration(ms)).join("\n");
  return h_flex().id(`time-${task.n}`).items_center().gap(4).flex_none()
    .tooltip(breakdown || "Starting")
    .child(svg(CLOCK).size(12).text_color(theme().muted))
    .child(div().text_size(12).text_color(theme().muted).child(duration(total)));
}

function reviewRounds(history) {
  const rows = [];
  for (const event of history) {
    if (event.kind === "review") {
      const match = /^Round (\d+): (\d+) open findings$/.exec(event.text);
      rows.push({ round: match?.[1], count: match?.[2], events: [event] });
      continue;
    }
    const row = rows.at(-1);
    if (!row || !["decision", "arbiter", "steer", "fix", "you"].includes(event.kind)) continue;
    row.events.push(event);
    if (event.kind === "fix") {
      const match = /^(\d+) fixed, (\d+) rejected$/.exec(event.text);
      row.fixed = match?.[1];
      row.rejected = match?.[2];
    }
  }
  return rows.filter((row) => row.round).reverse();
}

export function deferredReport(run) {
  return run.tasks.flatMap((task) => (task.deferred ?? []).map((f) =>
    `PR #${task.pr} · R${task.round} · ${f.id} · ${f.severity} · ${f.where} — ${f.title}`));
}

function iconButton(id, icon, tip, action) {
  const t = theme();
  return div().id(id).size(32).flex_none().flex().items_center().justify_center().rounded(8)
    .border_1().border_color(t.input).bg(t.raised).cursor_pointer().hover((s) => s.opacity(0.88))
    .tooltip(tip).on_click(action)
    .child(svg(`mods/review/icons/${icon}.svg`).size(15).text_color(t.foreground));
}

function link(id, text, action) {
  return div().id(id).flex_none().text_size(12.5).text_color(theme().accent).cursor_pointer()
    .hover((s) => s.underline()).on_click(action).child(text);
}

// A quiet button with an agent's logo: it shows the agent's pane.
function agentLink(id, agent, tooltip, action) {
  const t = theme();
  return div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).cursor_pointer()
    .opacity(0.5).hover((s) => s.opacity(1).bg(t.hover))
    .on_click(action).tooltip(tooltip)
    .child(logo(agent, 13));
}

/** The run panel: the agents, the progress and the task list of one run. */
export class RunPanel {
  init(cx) {
    this.id = props().id;
    this.opened = new Set();
    this.repoUrl = null;
    this.scroll = ScrollHandle.new();
    this.scrolledTab = null;
    cx.timer.every(5000, (cx) => cx.notify());
    cx.timer.every(WATCH_MS, (cx) => {
      if (this.onScreen()) cx.notify();
    });

    const run = runById(this.id);
    if (!run) return;

    // The PR links need the web URL of the repo; gh knows it also for an SSH remote.
    cx.spawn(async (cx) => {
      const out = await exec("gh", ["repo", "view", "--json", "url", "-q", ".url"], { cwd: run.cwd, on: run.machine }).catch(() => null);
      if (out?.code === 0) this.repoUrl = out.stdout.trim();
      cx.notify();
    });
  }

  act(run, task, action, cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        await resolve(run, task, action);
      } catch (e) {
        notify({ title: "Drove: the decision failed", body: String(e?.message ?? e), level: "error" });
      }
      this.busy = false;
      cx.notify();
    });
  }

  showAgent(terminal, tab) {
    if (!terminal) return;
    herdrRun("tab.select", { id: tabOf(terminal, tab) });
    herdrRun("pane.focus", { terminal });
  }

  prLink(run, task) {
    const t = theme();
    const text = `PR #${task.pr}`;

    if (!this.repoUrl) return div().flex_none().text_size(12.5).text_color(t.muted).child(text);
    return link(`pr-${task.n}`, text, () => exec("open", [`${this.repoUrl}/pull/${task.pr}`]))
      .tooltip(task.state === "approved" ? "Open the PR" : "Open the draft PR");
  }

  header(run) {
    const t = theme();
    const done = run.tasks.filter((x) => x.state === "approved" || x.state === "skipped").length;
    const togglePause = () => updateRun(run.id, { status: run.status === "paused" ? "running" : "paused" });
    const canPause = run.status === "running" || run.status === "paused";
    // The tabs and the drove go first: the worktrees can take minutes to remove.
    const close = async () => {
      closeSlotTabs(run);
      dropRun(run.id);
      if (run.panel) herdrRun("pane.close", { pane: run.panel });
      await removeSlotWorktrees(run);
    };

    const agent = (role, icon, name) => h_flex().gap(6).items_center().min_w(0)
      .child(div().w(92).flex_none().text_color(t.muted).child(role))
      .child(icon)
      .child(div().min_w(0).truncate().text_color(t.foreground).child(name));
    const count = (n, word, color) => h_flex().gap(4).flex_none()
      .child(div().font_semibold().text_color(color).child(String(n)))
      .child(div().child(word));
    const of = (state) => run.tasks.filter((x) => x.state === state).length;

    const segment = (task) => {
      const colors = { approved: APPROVED, skipped: t.dim, needs: t.blocked, active: WORKING };
      return div().flex_1().h(6).rounded(3).bg(colors[task.state] ?? t.border);
    };

    const status = run.status === "running" ? "" : run.status;

    return v_flex().gap(10).px(16).pt(14).pb(12).border_b(1).border_color(t.border)
      .child(h_flex().gap(8).items_center()
        .child(svg("mods/review/icons/drove.svg").size(16).flex_none().text_color(t.muted))
        .child(div().flex_1().truncate().text_size(15).font_semibold().child(run.title ?? `Drove · ${run.tabName}`))
        .when(canPause, (el) => el.child(run.status === "paused"
          ? iconButton(`rp-pause-${run.id}`, "play", "Resume", togglePause)
          : iconButton(`rp-pause-${run.id}`, "pause", "Pause", togglePause)))
        .when(canPause, (el) => el.child(iconButton(`rp-stop-${run.id}`, "stop", "Stop", () => updateRun(run.id, { status: "stopped" }))))
        .when(!canPause, (el) => el.child(button(`rp-close-${run.id}`, "Close the drove", {}, close))))
      .child(v_flex().gap(3).text_size(13)
        .child(agent("Orchestrator", logo({ icon: "icons/claude.svg" }, 14), (run.orchestrator ?? ORCHESTRATOR).label))
        .child(agent("Author", logo(run.authorAgent, 14), run.authorAgent.label))
        .child(agent("Reviewer", logo(run.reviewer.agent, 14), run.reviewer.label)))
      .child(h_flex().gap(3).children(run.tasks.map(segment)))
      .child(h_flex().gap(14).items_center().text_size(13).text_color(t.muted)
        .child(count(done, "approved", APPROVED))
        .child(count(of("active"), "in progress", WORKING))
        .when(of("needs") > 0, (el) => el.child(count(of("needs"), "need you", t.blocked)))
        .child(count(of("queued"), "queued", t.foreground))
        .child(div().ml_auto().flex_none().child([status, elapsed((run.finished ?? Date.now()) - run.created)].filter(Boolean).join(" · "))));
  }

  // A queued task waits when the task it builds on is not finished yet.
  // What a queued task waits for: "task N", "all tasks", or nothing.
  waits(run, task) {
    if (task.state !== "queued") return null;
    const finished = (x) => x.state === "skipped" || (x.state === "approved" && (!run.merge || x.merged || x.mergeLeft));

    if (task.after === "all") return run.tasks.some((x) => x.n !== task.n && !finished(x)) ? "all tasks" : null;
    const open = depsOf(run, task).filter((x) => !finished(x)).map((x) => x.n);
    if (open.length === 0) return null;
    return open.length === 1 ? `task ${open[0]}` : `tasks ${open.join(", ")}`;
  }

  icon(run, task) {
    const t = theme();
    if (task.state === "active") return svg(SPINNER).size(16).text_color(WORKING).spin(900);
    if (task.state === "approved") return svg(CHECK).size(16).text_color(APPROVED);
    if (task.state === "needs") return div().size(16).rounded(8).bg(t.blocked).flex().items_center().justify_center()
      .text_size(11).font_semibold().text_color(t.background).child("!");
    if (this.waits(run, task)) return svg(CLOCK).size(16).text_color(t.dim);
    return div().size(14).m(1).rounded(7).border_1().border_color(t.dim);
  }

  // The links that help with the task in work: its PR, its agents and the last review.
  links(run, task) {
    // The review of the current round has no file while the reviewer writes it.
    const shown = task.step === "review" ? task.round - 1 : task.round;
    const openReview = () => openOverlay({
      mod: "review", kind: "dialog", width: 820, height: 760,
      props: { view: "reviews", id: run.id, n: task.n, round: shown },
    });
    const reviewerLive = Boolean(task.reviewer) && isLive(task.reviewer);

    const authorLive = task.state === "active" || task.state === "needs";
    const slot = slotOf(run, task);

    const status = task.step === "write" && task.checkpoint ? "Full suite"
      : task.accept ? "Acceptance" : task.clean ? "Cleanup"
      : task.step === "review" ? `Reviewing · R${task.round}` : STEP_TEXT[task.step] ?? "Starting";
    return h_flex().gap(10).items_center()
      .when(task.state === "active", (el) => el.child(div().id(`phase-${task.n}`).text_size(12).text_color(WORKING)
        .truncate().tooltip(task.step === "verify-wait" ? "Approved · waiting for a test slot" : status).child(status)))
      .when(Boolean(task.pr), (el) => el.child(this.prLink(run, task)))
      .when(shown > 0, (el) => el.child(link(`rf-${task.n}`, shown > 1 ? `${shown} reviews` : "Review", openReview)))
      .child(div().flex_1())
      .child(h_flex().gap(2).items_center()
        .when(authorLive, (el) => el.child(agentLink(`au-${task.n}`, run.authorAgent, "Show the author", () => this.showAgent(slot.author, slot.tab))))
        .when(reviewerLive, (el) => el.child(agentLink(`rv-${task.n}`, (task.reviewerSwap ?? run.reviewer).agent, "Show the reviewer", () => this.showAgent(task.reviewer, run.tab)))));
  }

  disclosure(id, title, content) {
    const expanded = this.opened.has(id);
    return v_flex().gap(6).min_w(0)
      .child(h_flex().id(id).items_center().gap(6).py(3).cursor_pointer()
        .on_click((_e, cx) => this.toggle(id, cx))
        .child(div().w(10).text_color(theme().muted).child(expanded ? "▾" : "▸"))
        .child(title))
      .when(expanded, (el) => el.child(content()));
  }

  events(entries) {
    const t = theme();
    return v_flex().gap(8).pl(16).pb(6).children(entries.filter(h => h.text).map(h =>
      v_flex().gap(2)
        .child(div().text_size(11).text_color(t.muted).child(HISTORY_LABEL[h.kind] ?? h.kind))
        .child(div().text_color(t.foreground).child(h.text))));
  }

  history(task) {
    const t = theme();
    const rows = reviewRounds(task.history);
    if (!rows.length) return this.disclosure(`log-${task.n}`, div().text_color(t.muted).child("Activity"), () => this.events(task.history));
    const key = i => `round-${task.n}-${rows.length - i}`;
    const tip = row => [`Round ${row.round}`, row.fixed != null && `${row.fixed} fixed`,
      Number(row.rejected) > 0 && `${row.rejected} rejected`].filter(Boolean).join(" · ");
    const selected = rows.findIndex((_, i) => this.opened.has(key(i)));
    return v_flex().gap(6)
      .child(h_flex().gap(4).items_center().flex_wrap()
        .child(div().text_color(t.muted).child("Findings"))
        .when(rows.length > 5, el => el.child(div().text_color(t.dim).tooltip("See Activity for earlier rounds").child("…")))
        .children(rows.slice(0, 5).map((row, i) => h_flex().items_center().gap(4)
          .child(div().id(key(i)).px(3).py(2).rounded(4).cursor_pointer().tooltip(tip(row))
            .text_color(i === 0 || i === selected ? t.foreground : t.muted)
            .when(i === selected, el => el.bg(t.selected))
            .on_click((_e, cx) => {
              if (selected >= 0 && selected !== i) this.opened.delete(key(selected));
              this.toggle(key(i), cx);
            }).child(row.count))
          .when(i > 0, el => el.child(div().text_color(t.dim).child("→")))).reverse())
        .child(div().flex_1())
        .child(link(`log-${task.n}`, "Activity", (_e, cx) => this.toggle(`log-${task.n}`, cx))))
      .when(selected >= 0, el => el.child(this.events(rows[selected].events)))
      .when(this.opened.has(`log-${task.n}`), el => el.child(this.events(task.history)));
  }

  needsBody(run, task) {
    const t = theme();
    const report = task.needs?.report;
    const line = (report && statusOf(report)) || task.needs?.summary || "";
    // The report has tables: it opens in a wide view, and the panel keeps one line of it.
    const readReport = () => openOverlay({
      mod: "review", kind: "dialog", width: 980, height: 820,
      props: { view: "decision", id: run.id, n: task.n },
    });
    const reportButton = report ? [button(`rp-report-${task.n}`, "Read the report", { primary: true }, readReport)] : [];
    const choices = choicesOf(run, task).map(([action, text, primary]) => [action, text, primary && !report]);

    return v_flex().gap(8)
      .child(div().text_size(12.5).text_color(t.foreground).child(line))
      .child(h_flex().gap(6).flex_wrap()
        .children(reportButton)
        .children(choices.map(([action, text, primary]) => button(`rp-${action}-${task.n}`, this.busy ? "…" : text,
          { primary: Boolean(primary), enabled: !this.busy }, (_e, cx) => this.act(run, task, action, cx)))))
      .child(this.links(run, task));
  }

  details(run, task) {
    const t = theme();
    const open = task.state === "active" || task.state === "needs";
    const rounds = task.round ? `Round ${task.round} of ${task.maxRounds}` : `up to ${task.maxRounds} rounds`;
    const facts = [`${PRESETS[task.effort].label} review`, rounds];
    const waits = this.waits(run, task);
    if (waits) facts.push(`waits for ${waits}`);
    else if (task.after === "all") facts.push("after all tasks");
    else if (task.after) facts.push(`builds on task ${task.after}`);
    if (task.base) facts.push(`from ${task.base}`);

    const brief = () => v_flex().gap(6)
      .child(div().text_color(t.muted).child(facts.join(" · ")))
      .when(Boolean(task.body), el => el.child(div().min_w(0).text_color(t.foreground)
        .child(TextView.markdown(`task-body-${run.id}-${task.n}`, task.body).raw_html(false).selectable(true).scrollable(false))));
    return v_flex().gap(6).text_size(12.5)
      .when(!open && Boolean(task.pr), el => el.child(this.links(run, task)))
      .when(Boolean(task.history?.length), el => el.child(this.history(task)))
      .child(task.history?.length
        ? this.disclosure(`brief-${task.n}`, div().text_color(t.muted).child("Task details"), brief)
        : brief());
  }

  toggle(key, cx) {
    if (this.opened.has(key)) this.opened.delete(key);
    else this.opened.add(key);
    cx.notify();
  }

  // A one-line row: the title, then what matters for its state at the right.
  trailing(run, task) {
    const t = theme();

    if (task.state === "active" || task.state === "needs") return timer(task);
    if (task.state === "approved") {
      // A merged PR needs no word; the details show its rounds.
      const merge = !run.merge || task.merged ? "" : task.mergeLeft ? "open" : "merging";
      return h_flex().gap(10).items_center().flex_none()
        .when(Boolean(task.started), (el) => el.child(timer(task)))
        .when(Boolean(merge), (el) => el.child(div().text_size(12).text_color(t.dim).child(merge)))
        .when(Boolean(task.pr), (el) => el.child(this.prLink(run, task)));
    }
    if (task.state === "skipped") return div().flex_none().text_size(12).text_color(t.dim).child("Skipped");
    return div();
  }

  row(run, task) {
    const t = theme();
    const open = task.state === "active" || task.state === "needs";
    const background = task.state === "needs" ? t.selected : task.state === "active" ? t.hover : t.surface;
    const titleColor = task.state === "queued" || task.state === "skipped" ? t.muted : t.foreground;

    const shown = this.opened.has(task.n);

    return h_flex().id(`task-${task.n}`).gap(10).px(16).py(open || shown ? 12 : 8).items_start()
      .border_b(1).border_color(t.border).bg(background)
      .child(h_flex().h(20).flex_none().items_center().child(this.icon(run, task)))
      .child(v_flex().flex_1().min_w(0).gap(8)
        .child(h_flex().id(`th-${task.n}`).gap(10).items_center().min_w(0).cursor_pointer()
          .on_click((_e, cx) => this.toggle(task.n, cx))
          .child(div().flex_1().min_w(0).text_size(13.5).line_height("20px").text_color(titleColor)
            .when(!shown, (el) => el.truncate().tooltip(task.title))
            .when(open || shown, (el) => el.font_medium())
            .child(`${task.n}. ${task.title}`))
          .child(this.trailing(run, task)))
        .when(task.state === "active", (el) => el.child(this.links(run, task)))
        .when(task.state === "needs", (el) => el.child(this.needsBody(run, task)))
        .when(shown, (el) => el.child(this.details(run, task))));
  }

  onScreen() {
    const run = runById(this.id);
    if (!run) return false;

    const tab = shownTab();
    const panelPanes = [run.panel, ...(run.slots ?? []).map((s) => s.panel)].filter(Boolean);
    return panes().some((p) => p.tab === tab && panelPanes.includes(p.pane));
  }

  /** The row of the task that the slot of the shown tab works on, or -1 in a tab with no slot task. */
  slotTaskRow(run) {
    const tab = shownTab();
    const slot = (run.slots ?? []).find((s) => s.tab === tab);
    if (!slot) return -1;

    return run.tasks.findIndex((t) => t.slot === slot.k && (t.state === "active" || t.state === "needs"));
  }

  // When a slot tab shows, its panel goes to the slot's task: the list of all tasks can start far above it.
  scrollToSlotTask(run) {
    if (!this.onScreen()) {
      this.scrolledTab = null;
      return;
    }

    const tab = shownTab();
    if (this.scrolledTab === tab) return;

    this.scrolledTab = tab;
    const row = this.slotTaskRow(run);
    if (row >= 0) this.scroll.scroll_to_item(row);
  }

  // Only a panel on screen gets a size, so the drove panel in the shown tab is this one.
  // Right after its tab shows, it takes the stored sizes; later changes are the person's, and become the stored sizes.
  syncSplits(run, cx) {
    const tab = shownTab();
    const panelPanes = [run.panel, ...(run.slots ?? []).map((s) => s.panel)].filter(Boolean);
    const panel = panes().find((p) => p.tab === tab && panelPanes.includes(p.pane));
    if (!panel || !this.width) {
      this.syncTab = null;
      return;
    }

    const slot = (run.slots ?? []).find((s) => s.tab === tab);
    const author = slot?.author ?? run.author;
    // A mod pane has no terminal either: with no author, `p.terminal === author` finds the panel itself.
    const authorPane = author ? panes().find((p) => p.tab === tab && p.terminal === author) : null;
    const rightPane = panes().find((p) => p.tab === tab && p.terminal && p.terminal !== author);
    // The panel alone fills the tab: its width is not a size to give to the other tabs.
    if (!authorPane) return;
    // A row has one cell per column; terminals() gives no width.
    const cols = terminalRows(author, 0, 1)?.rows?.[0]?.cells?.length ?? null;
    const now = Date.now();

    if (this.syncTab !== tab) {
      this.syncTab = tab;
      this.syncUntil = now + SYNC_MS;
      this.baseline = null;
      cx.timer.after(SYNC_MS + 50, (cx) => cx.notify());
    }

    const target = { panel: run.layout?.panel ?? WIDTH, cols: run.layout?.cols ?? null };
    const panelOff = Math.round(target.panel - this.width);
    const colsOff = target.cols && cols ? target.cols - cols : 0;

    // The last author step and its effect give the pixels per column.
    const last = this.lastStep;
    if (last && cols && cols !== last.cols) {
      this.cellPx = last.px / Math.abs(cols - last.cols);
      this.lastStep = null;
    }

    if (now < this.syncUntil) {
      if (now - (this.resizedAt ?? 0) < RESIZE_GAP_MS) return;

      // pane.resize moves the named border outward, so the pane grows. A pane shrinks when its neighbor grows.
      let step = null;
      if (Math.abs(panelOff) > 4) {
        const px = Math.abs(panelOff);
        if (panelOff > 0) step = { pane: panel.pane, direction: "right", px };
        else if (authorPane) step = { pane: authorPane.pane, direction: "left", px };
      } else if (authorPane && Math.abs(colsOff) > 1) {
        const px = Math.max(1, Math.round(Math.abs(colsOff) * (this.cellPx ?? CELL_PX)));
        if (colsOff > 0) step = { pane: authorPane.pane, direction: "right", px };
        else if (rightPane) step = { pane: rightPane.pane, direction: "left", px };
        if (step) this.lastStep = { cols, px };
      }
      if (!step) return;

      this.resizedAt = now;
      cx.spawn(async () => herdrRun("pane.resize", step));
      // A resize of the author pane does not change the panel's size, so nothing else draws it again.
      cx.timer.after(RESIZE_GAP_MS + 50, (cx) => cx.notify());
      return;
    }

    // A tab that cannot take the stored sizes keeps its own; only a later change is the person's.
    const current = { panel: Math.round(this.width), cols };
    if (!this.baseline) {
      this.baseline = current;
      return;
    }

    const moved = Math.abs(current.panel - this.baseline.panel) > 4 || current.cols !== this.baseline.cols;
    if (!moved) return;

    this.baseline = current;
    updateRun(run.id, { layout: current });
  }

  render(cx) {
    const t = theme();
    const run = runById(this.id);

    if (!run) {
      return v_flex().size_full().p(16).bg(t.surface).text_color(t.muted).text_size(13).child("This drove is gone.");
    }

    const report = deferredReport(run);
    const measure = (size, cx) => {
      this.width = size.width;
      this.syncSplits(run, cx);
    };
    this.syncSplits(run, cx);
    this.scrollToSlotTask(run);

    return v_flex().id("run-panel").size_full().min_h(0).bg(t.surface).text_color(t.foreground)
      .on_size_change(measure)
      .child(this.header(run))
      .child(v_flex().id("run-tasks").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
        .when(run.checkEvery === "final", (el) => el.child(div().p(10).text_size(12).text_color(t.muted)
          .child(`Authors ${run.parallel} · Verification ${run.verifyLimit} · Full suite at the end`)))
        .when(report.length > 0, (el) => el.child(v_flex().p(10).gap(6)
          .child(div().id("deferred").cursor_pointer().text_size(13).child(`Deferred findings (${report.length}) ${this.showReport ? "−" : "+"}`)
            .on_click((_e, cx) => { this.showReport = !this.showReport; cx.notify(); }))
          .when(Boolean(this.showReport), (box) => box.children(report.map((line) => div().text_size(12).child(line))))))
        .children(run.tasks.map((task) => this.row(run, task))));
  }
}
