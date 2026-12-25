import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, exec } from "herdr";
import { reviewers, defaultReviewer } from "./jobs.js";
import { PRESETS, ORCHESTRATOR, DEFAULT_PARALLEL, makeRun, addRun, updateRun, draftOf, saveDraft, dropDraft } from "./run.js";
import { openRunPanel } from "./start.js";
import { Launch } from "./launch.js";
import { reviewerSelect, logo } from "./picker.js";
import { button, label } from "./ui.js";

const EFFORTS = Object.keys(PRESETS);
const PARALLEL = [1, 2, 3];

/** The New run dialog: a plan file, a reviewer, then the tasks that the orchestrator split from the plan.
 *  Its work is a draft in shared state, so closing the dialog loses nothing and the split goes on. */
export class NewRun {
  init(cx) {
    this.source = props().source;
    this.list = [];
    this.menu = null;
    this.query = "";
    this.highlight = 0;
    this.listScroll = ScrollHandle.new();
    this.search = InputState.new({ placeholder: "Search" });
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value();
      this.highlight = 0;
      cx.notify();
    });
    this.plan = InputState.new({ placeholder: "docs/plan.md" });
    this.plan.set_value(this.draft()?.plan ?? "docs/plan.md");
    cx.timer.every(1000, (cx) => {
      if (this.splitting()) cx.notify();
    });

    cx.spawn(async (cx) => {
      this.list = await reviewers(this.source.machine);
      const saved = this.draft()?.reviewer;
      const agent = this.list.find((a) => a.key === saved?.key) ?? defaultReviewer(this.list, this.source.family);
      if (agent) this.pickAgent(agent, saved?.model ?? agent.model, agent.effort);
      cx.notify();
    });
  }

  draft() {
    return draftOf(this.source.tab);
  }

  get tasks() {
    return this.draft()?.tasks ?? null;
  }

  splitting() {
    const status = this.draft()?.status;
    return status === "requested" || status === "splitting";
  }

  // The chosen reviewer goes into the draft, so it comes back when the dialog opens again.
  pickOption(o, cx) {
    Launch.prototype.pickOption.call(this, o, cx);
    saveDraft(this.source.tab, { source: this.source, reviewer: { key: this.agent.key, model: this.model?.id ?? null } });
  }

  close() {
    closeOverlay(props().overlay);
  }

  // The Button runs the split, so it goes on when this dialog closes.
  split(cx) {
    if (this.splitting()) return;

    const reviewer = this.agent ? { key: this.agent.key, model: this.model?.id ?? null } : null;
    saveDraft(this.source.tab, { source: this.source, plan: this.plan.value().trim(), reviewer, status: "requested", tasks: null, error: null });
    cx.notify();
  }

  cycleEffort(task, cx) {
    const next = EFFORTS[(EFFORTS.indexOf(task.effort) + 1) % EFFORTS.length];
    saveDraft(this.source.tab, { tasks: this.tasks.map((t) => (t.n === task.n ? { ...t, effort: next } : t)) });
    cx.notify();
  }

  parallel() {
    return this.draft()?.parallel ?? DEFAULT_PARALLEL;
  }

  cycleParallel(cx) {
    const next = PARALLEL[(PARALLEL.indexOf(this.parallel()) + 1) % PARALLEL.length];
    saveDraft(this.source.tab, { source: this.source, parallel: next });
    cx.notify();
  }

  merge() {
    return this.draft()?.merge === undefined ? "squash" : this.draft().merge;
  }

  toggleMerge(cx) {
    saveDraft(this.source.tab, { source: this.source, merge: this.merge() ? null : "squash" });
    cx.notify();
  }

  discard() {
    dropDraft(this.source.tab);
    this.close();
  }

  progress() {
    const t = theme();
    const seconds = Math.round((Date.now() - (this.draft()?.started ?? Date.now())) / 1000);

    return v_flex().flex_1().items_center().justify_center().gap(10).p(24).rounded(8).border_1().border_color(t.border)
      .child(h_flex().gap(10).items_center()
        .child(svg("mods/workspace-chrome/spinner.svg").size(16).text_color(t.working).spin(900))
        .child(div().text_size(14).font_medium().child(`The orchestrator splits ${this.draft()?.plan} into tasks · ${seconds} s`)))
      .child(div().text_size(13).text_color(t.muted).child("This takes up to a minute or two."))
      .child(div().text_size(13).text_color(t.muted)
        .child("You can close this dialog: the split goes on, and the tab bar button shows when it is ready."));
  }

  start(cx) {
    if (this.starting) return;
    this.starting = true;
    this.error = null;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        await this.launch();
        this.close();
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.starting = false;
        cx.notify();
      }
    });
  }

  async launch() {
    const src = this.source;
    if (!src.terminal) throw new Error("No agent runs in this tab. Start the author agent first.");

    const branch = await exec("git", ["branch", "--show-current"], { cwd: src.cwd, on: src.machine });
    const base = branch.stdout.trim();
    if (!base) throw new Error("The folder has no checked-out branch.");

    const known = this.list.find((a) => a.name === src.program);
    const authorAgent = { label: src.program, icon: known?.icon ?? "icons/agent.svg", tint: known ? known.tint : true };
    const reviewer = {
      agent: { key: this.agent.key, run: this.agent.run, icon: this.agent.icon, tint: this.agent.tint, name: this.agent.name },
      model: this.model?.id ?? null,
      label: this.model?.name ?? this.agent.name,
      efforts: this.model?.efforts ?? [],
    };

    const run = makeRun({ source: src, author: src.terminal, authorAgent, reviewer, plan: this.draft().plan, tasks: this.tasks, base, parallel: this.parallel(), merge: this.merge() });
    await exec("mkdir", ["-p", run.dir], { on: src.machine });
    addRun(run);
    dropDraft(src.tab);
    const panel = await openRunPanel(run.id, src.terminal);
    updateRun(run.id, { panel });
  }

  taskRow(task, cx) {
    const t = theme();
    const preset = PRESETS[task.effort];

    return h_flex().id(`nr-task-${task.n}`).gap(10).px(10).py(8).items_start().border_b(1).border_color(t.border)
      .child(div().w(22).flex_none().text_color(t.dim).child(String(task.n)))
      .child(div().flex_1().min_w(0).child(task.title))
      .child(div().w(64).flex_none().text_size(12.5).text_color(t.dim).child(task.after ? `after ${task.after}` : "base"))
      .child(h_flex().id(`nr-effort-${task.n}`).w(96).h(28).px(10).flex_none().items_center().rounded(14).cursor_pointer()
        .bg(t.raised).hover((s) => s.bg(t.hover)).text_size(12.5)
        .on_click((_e, cx) => this.cycleEffort(task, cx))
        .child(`${preset.label} ▾`))
      .child(div().w(64).flex_none().text_size(12.5).text_color(t.muted).child(`${preset.rounds} ${preset.rounds === 1 ? "round" : "rounds"}`));
  }

  render(cx) {
    const t = theme();
    const rounds = (this.tasks ?? []).reduce((sum, task) => sum + PRESETS[task.effort].rounds, 0);
    const ready = Boolean(this.tasks?.length) && Boolean(this.agent) && !this.starting;
    const splitting = this.splitting();
    const error = this.error ?? this.draft()?.error;
    const splitText = splitting ? "Splitting…" : this.tasks ? "Split again" : "Split the plan";

    return v_flex().id("new-run").size_full().min_h(0).p(20).bg(t.popover).text_color(t.foreground).text_size(13.5)
      .child(div().text_size(16).font_semibold().child("New drove"))
      .child(div().pt(4).text_size(13).text_color(t.muted)
        .child("Each task becomes a PR, and a reviewer reviews it until approval or the round limit. A task starts when the task it builds on is approved."))

      .child(label("Author and orchestrator"))
      .child(h_flex().gap(16).text_size(13)
        .child(h_flex().gap(6).items_center().child(div().text_color(t.dim).child("Author")).child(this.source.program ?? "no agent in this tab"))
        .child(h_flex().gap(6).items_center().child(div().text_color(t.dim).child("Orchestrator"))
          .child(logo({ icon: "icons/claude.svg" }, 14)).child(ORCHESTRATOR.label)))

      .child(label("Reviewer"))
      .child(reviewerSelect(this))

      .child(label("Tasks at once"))
      .child(h_flex().gap(10).items_center()
        .child(h_flex().id("nr-parallel").h(30).px(12).items_center().rounded(15).cursor_pointer()
          .bg(t.raised).hover((s) => s.bg(t.hover)).text_size(13)
          .on_click((_e, cx) => this.cycleParallel(cx))
          .child(`${this.parallel()} ▾`))
        .child(div().text_size(12.5).text_color(t.muted)
          .child(this.parallel() === 1 ? "One task at a time, in plan order." : "Slots after the first get their own worktree and tab.")))

      .child(label("After approval"))
      .child(h_flex().gap(10).items_center()
        .child(h_flex().id("nr-merge").h(30).px(12).items_center().rounded(15).cursor_pointer()
          .bg(t.raised).hover((s) => s.bg(t.hover)).text_size(13)
          .on_click((_e, cx) => this.toggleMerge(cx))
          .child(`${this.merge() ? "Squash and merge" : "Leave the PR open"} ▾`))
        .child(div().text_size(12.5).text_color(t.muted)
          .child(this.merge() ? "A task that builds on another starts after that PR is merged." : "PRs stack on the branch of the task they build on.")))

      .child(label("Plan file"))
      .child(h_flex().gap(8)
        .child(h_flex().flex_1().h(36).px(10).items_center().rounded(8).border_1().border_color(t.input).bg(t.background)
          .child(Input.new(this.plan).flex_1().text_size(13.5).text_color(t.foreground)))
        .child(button("nr-split", splitText, { primary: !this.tasks, enabled: !splitting }, (_e, cx) => this.split(cx))))

      .when(splitting, (el) => el.child(div().h(14)).child(this.progress()))

      .when(Boolean(this.tasks?.length) && !splitting, (el) => el
        .child(label("Tasks · \"after N\" builds on task N · click an effort to change it"))
        .child(v_flex().id("nr-tasks").flex_1().min_h(0).overflow_y_scrollbar().rounded(8).border_1().border_color(t.border)
          .children(this.tasks.map((task) => this.taskRow(task, cx)))))
      .when(!this.tasks?.length && !splitting, (el) => el.child(div().flex_1()))

      .when(Boolean(error), (el) => el.child(div().pt(10).text_size(13).text_color(t.blocked).child(error)))
      .child(h_flex().pt(16).gap(8).items_center()
        .child(div().flex_1().text_size(12.5).text_color(t.muted)
          .child(this.tasks?.length ? `${this.tasks.length} PRs · ${this.parallel()} at once · ${rounds} rounds at most` : ""))
        .child(button("nr-close", "Close", {}, () => this.close()))
        .when(Boolean(this.draft()), (el) => el.child(button("nr-discard", "Discard", {}, () => this.discard())))
        .child(button("nr-start", this.starting ? "Starting…" : "Start the drove", { primary: true, enabled: ready }, (_e, cx) => this.start(cx))));
  }
}

// The reviewer select needs the same menu methods as the Review dialog.
for (const name of ["pickAgent", "pickModel", "toggleMenu", "closeMenu", "listKey"]) {
  NewRun.prototype[name] = Launch.prototype[name];
}
