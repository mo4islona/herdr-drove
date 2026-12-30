import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Textarea, TextareaState, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, exec, readTextFile, pickFiles, shared, setShared } from "herdr";
import { reviewers, defaultReviewer, reviewerArgv, supportedEffort } from "./jobs.js";
import { PRESETS, ORCHESTRATOR, DEFAULT_PARALLEL, makeRun, addRun, updateRun, draftOf, saveDraft, dropDraft, planTitle } from "./run.js";
import { openRunPanel, openRunTab } from "./start.js";
import { Launch } from "./launch.js";
import { agentSelect, effortSelect, sameOption, optionText } from "./picker.js";
import { button, segmented, stepper, toggle } from "./ui.js";

const MAX_PARALLEL = 8;
const DEPTHS = Object.keys(PRESETS).map((key) => [key, PRESETS[key].label]);
const ROLES = ["author", "reviewer", "orchestrator"];
const DEFAULT_EFFORT = "medium";
// The roles of the last drove, so a new drove starts with the same choices.
const LAST_ROLES = "review.drove-roles";
// Settings that depend on the repo's test machine, by repo root.
const REPO_SETTINGS = "review.repo-settings";
// A suggestion only: the person sets the value for each repo.
const SUGGESTED_CHECK_EVERY = 10;
const MAX_CHECK_EVERY = 50;
const SETTINGS_WIDTH = 400;
const STEPS_SHOWN = 6;

// What the orchestrator did so far, from its `stream-json` log: the tools it ran and the task titles it wrote.
export function splitActivity(stream, cwd) {
  const steps = [];
  let text = "";
  let writing = false;

  for (const line of (stream ?? "").split("\n")) {
    let e;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }

    if (e.type === "assistant") {
      for (const block of e.message?.content ?? []) {
        if (block.type === "tool_use") steps.push(toolStep(block, cwd));
      }
    }
    const delta = e.type === "stream_event" ? e.event?.delta : null;
    if (delta?.type === "text_delta") {
      text += delta.text;
      writing = true;
    }
    if (e.type === "stream_event" && e.event?.type === "content_block_start" && e.event.content_block?.type === "tool_use") writing = false;
  }

  const titles = [...text.matchAll(/"title"\s*:\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\\"/g, '"'));
  return { steps, titles, writing };
}

function toolStep({ name, input = {} }, cwd) {
  const path = (p) => (p?.startsWith(`${cwd}/`) ? p.slice(cwd.length + 1) : p);
  if (name === "Read") return `Reads ${path(input.file_path)}`;
  if (name === "Grep") return `Searches for "${input.pattern}"`;
  if (name === "Glob") return `Looks for ${input.pattern}`;
  return name;
}

/** The New drove dialog: settings on the left, the plan or its tasks on the right.
 *  Its work is a draft in shared state, so closing the dialog loses nothing and the split goes on. */
export class NewRun {
  init(cx) {
    this.source = props().source;
    this.list = [];
    this.menu = null;
    this.query = "";
    this.highlight = 0;
    this.pane = null;
    this.listScroll = ScrollHandle.new();
    this.search = InputState.new({ placeholder: "Search" });
    this.search.on("change", (_e, cx) => {
      this.query = this.search.value();
      this.highlight = 0;
      cx.notify();
    });


    this.slots = InputState.new({ value: String(this.parallel()) });
    this.slots.on("change", (_e, cx) => {
      const n = Number(this.slots.value());
      if (Number.isInteger(n) && n >= 1 && n <= MAX_PARALLEL) this.setParallel(n, cx, false);
    });
    this.slots.on("blur", (_e, cx) => this.slots.set_value(String(this.parallel())));

    this.testRunsField = InputState.new({ value: String(this.testRuns()) });
    this.testRunsField.on("change", (_e, cx) => {
      const n = Number(this.testRunsField.value());
      if (Number.isInteger(n) && n >= 1 && n <= MAX_PARALLEL) this.setTestRuns(n, cx, false);
    });
    this.testRunsField.on("blur", (_e, cx) => this.testRunsField.set_value(String(this.testRuns())));

    this.checkEveryField = InputState.new({ value: String(this.checkEvery()) });
    this.checkEveryField.on("change", (_e, cx) => {
      const n = Number(this.checkEveryField.value());
      if (Number.isInteger(n) && n >= 1 && n <= MAX_CHECK_EVERY) this.setCheckEvery(n, cx, false);
    });
    this.checkEveryField.on("blur", (_e, cx) => this.checkEveryField.set_value(String(this.checkEvery())));

    this.planName = this.draft()?.planName ?? null;
    this.planBox = TextareaState.new({ placeholder: "Paste the plan here, or open a file" });
    this.planBox.set_value(this.draft()?.planBody ?? "");
    this.planBox.on("change", (_e, cx) => cx.notify());
    // The draft keeps the text, so a closed dialog loses no paste.
    this.planBox.on("blur", () => saveDraft(this.source.tab, { source: this.source, planBody: this.planBox.value(), planName: this.planName }));

    this.activity = { steps: [], titles: [], writing: false };
    cx.timer.every(1000, (cx) => {
      if (!this.splitting()) return;
      cx.notify();
      const log = this.draft()?.log;
      if (log) cx.spawn(async (cx) => {
        this.activity = splitActivity(await readTextFile(log).catch(() => null), this.source.cwd);
        cx.notify();
      });
    });

    cx.spawn(async (cx) => {
      await this.checkFolder();
      this.base = await this.baseBranch().catch(() => null);
      this.repo = await this.repoRoot().catch(() => null);
      this.testRunsField.set_value(String(this.testRuns()));
      this.checkEveryField.set_value(String(this.checkEvery()));
      cx.notify();
    });

    cx.spawn(async (cx) => {
      this.list = await reviewers(this.source.machine);
      this.restore();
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

  // --- The agents ------------------------------------------------------------------------

  // The agent of this tab, as the first author option.
  tabOption() {
    if (!this.source.terminal) return null;
    const known = this.list.find((a) => a.name === this.source.program);
    const agent = known ?? { key: "tab", name: this.source.program, icon: "icons/agent.svg", tint: true, family: this.source.family };
    return { tab: true, agent, model: null, label: `${this.source.program} in this tab` };
  }

  optionOf(saved, list) {
    const agent = list.find((a) => a.key === saved?.key);
    if (!agent) return null;
    const model = agent.models.find((m) => m.id === saved.model) ?? agent.models.find((m) => m.id === agent.model) ?? agent.models[0] ?? null;
    return { agent, model };
  }

  defaultOption(agent) {
    if (!agent) return null;
    return { agent, model: agent.models.find((m) => m.id === agent.model) ?? agent.models[0] ?? null };
  }

  orchestratorList() {
    return this.list.filter((a) => a.key === "claude");
  }

  // The choices of the draft, else of the last drove, else: the tab's agent writes, the other family reviews, ORCHESTRATOR decides.
  restore() {
    const draft = { ...shared(LAST_ROLES), ...this.draft() };

    this.author = draft?.author?.tab ? this.tabOption() : this.optionOf(draft?.author, this.list);
    this.author ??= this.tabOption() ?? this.defaultOption(this.list[0]);

    this.reviewer = this.optionOf(draft?.reviewer, this.list)
      ?? this.defaultOption(defaultReviewer(this.list, this.author?.agent?.family ?? this.source.family));

    const claude = this.orchestratorList();
    this.orchestrator = this.optionOf({ key: "claude", model: draft?.orchestrator?.model ?? ORCHESTRATOR.model }, claude);

    this.efforts = Object.fromEntries(ROLES.map((role) => [role, draft?.[role]?.effort ?? null]));
  }

  // --- The efforts -----------------------------------------------------------------------

  // The tab's own agent and an agent with no model choice run at their own level.
  effortsOf(role) {
    const o = this[role];
    if (!o || o.tab) return [];
    return o.model?.efforts ?? [];
  }

  effortOf(role) {
    const efforts = this.effortsOf(role);
    if (efforts.length === 0) return null;
    return supportedEffort(efforts, this.efforts[role] ?? DEFAULT_EFFORT);
  }

  setRoleEffort(role, effort, cx) {
    this.efforts[role] = effort;
    this.save();
    this.closeMenu(cx);
  }

  save() {
    const pick = (role) => {
      const o = this[role];
      return o ? { key: o.agent.key, model: o.model?.id ?? null, effort: this.efforts[role] } : null;
    };
    const orchestrator = this.orchestrator?.model
      ? { model: this.orchestrator.model.id, label: this.orchestrator.model.name, effort: this.effortOf("orchestrator") }
      : null;

    const roles = {
      author: this.author?.tab ? { tab: true } : pick("author"),
      reviewer: pick("reviewer"),
      orchestrator,
    };
    saveDraft(this.source.tab, { source: this.source, ...roles });
    setShared(LAST_ROLES, roles);
  }

  optionsOf(name) {
    if (name === "author") return [this.tabOption(), ...this.list.flatMap((a) => (a.models.length ? a.models : [null]).map((model) => ({ agent: a, model })))].filter(Boolean);
    const list = name === "orchestrator" ? this.orchestratorList() : this.list;
    return list.flatMap((a) => (a.models.length ? a.models : [null]).map((model) => ({ agent: a, model })));
  }

  toggleMenu(name, cx) {
    if (this.menu === name) {
      this.closeMenu(cx);
      return;
    }
    this.menu = name;
    this.search.set_value("");
    this.query = "";
    this.highlight = Math.max(0, this.optionsOf(name).findIndex((o) => sameOption(o, this[name])));
    cx.notify();
  }

  closeMenu(cx) {
    this.menu = null;
    this.search.blur();
    cx.notify();
  }

  choose(name, o, cx) {
    this[name] = o;
    this.save();
    this.closeMenu(cx);
  }

  // --- The plan --------------------------------------------------------------------------

  // A chosen file fills the plan box, so the plan is always the text that the person sees.
  browse(cx) {
    cx.spawn(async (cx) => {
      const [file] = (await pickFiles({ prompt: "Choose the plan file" })) ?? [];
      if (!file) return;

      const text = await readTextFile(file).catch(() => null);
      if (text === null) {
        this.error = `Cannot read ${file}`;
        cx.notify();
        return;
      }

      const inRepo = file.startsWith(`${this.source.cwd}/`);
      this.planName = inRepo ? file.slice(this.source.cwd.length + 1) : file.split("/").pop();
      this.planBox.set_value(text);
      this.error = null;
      this.pane = "plan";
      cx.notify();
    });
  }

  planReady() {
    return Boolean(this.planBox.value().trim());
  }

  // A tab can stay open in a folder that is gone, for example a slot worktree of a finished drove.
  async checkFolder() {
    const src = this.source;
    const res = await exec("test", ["-d", src.cwd], { on: src.machine }).catch(() => null);
    this.folderGone = res?.code === 1;
    if (this.folderGone) return;

    // A tab with no terminal gives the space's folder, which can be outside any repo.
    const repo = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: src.cwd, on: src.machine }).catch(() => null);
    this.notRepo = Boolean(repo) && repo.code !== 0;
  }

  folderError() {
    const cwd = this.source.cwd;
    if (this.folderGone) return `The folder of this tab is gone: ${cwd}. Open New drove in a tab of the repo.`;
    if (this.notRepo) return `The folder of this tab is not in a git repo: ${cwd}. Open New drove in a tab of the repo.`;
    return null;
  }

  // The Button runs the split, so it goes on when this dialog closes.
  split(cx) {
    if (this.folderError() || this.splitting() || !this.planReady()) return;
    this.save();

    const plan = this.planName ?? "the pasted plan";
    saveDraft(this.source.tab, { plan, planName: this.planName, planBody: this.planBox.value(), status: "requested", tasks: null, error: null });
    this.pane = "tasks";
    cx.notify();
  }

  // The task field keeps its old name `effort`, so droves from before stay readable.
  setDepth(task, depth, cx) {
    saveDraft(this.source.tab, { tasks: this.tasks.map((t) => (t.n === task.n ? { ...t, effort: depth } : t)) });
    cx.notify();
  }

  // One depth for all tasks. Null when the tasks differ.
  allDepth() {
    const depths = new Set((this.tasks ?? []).map((t) => t.effort));
    return depths.size === 1 ? [...depths][0] : null;
  }

  setAllDepth(depth, cx) {
    saveDraft(this.source.tab, { tasks: this.tasks.map((t) => ({ ...t, effort: depth })) });
    cx.notify();
  }

  parallel() {
    return this.draft()?.parallel ?? DEFAULT_PARALLEL;
  }

  // `typed`: false when the field itself changed, so its text stays as the person typed it.
  setParallel(n, cx, typed = true) {
    saveDraft(this.source.tab, { source: this.source, parallel: n });
    if (typed) this.slots.set_value(String(n));
    cx.notify();
  }

  async repoRoot() {
    const root = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: this.source.cwd, on: this.source.machine });
    return root.code === 0 ? root.stdout.trim() || null : null;
  }

  repoKey() {
    return this.repo ?? this.source.cwd;
  }

  // How many tasks run the full test set at once. A repo with no saved value has no limit below "Tasks at once".
  testRuns() {
    return this.draft()?.testRuns ?? shared(REPO_SETTINGS)?.[this.repoKey()]?.testRuns ?? this.parallel();
  }

  setTestRuns(n, cx, typed = true) {
    this.saveRepoSetting("testRuns", n);
    if (typed) this.testRunsField.set_value(String(n));
    cx.notify();
  }

  // "merge": the full test set runs before each merge. "every": the verify step runs only the PR's tests,
  // and the full set runs after every checkEvery() merged tasks.
  fullTests() {
    return this.draft()?.fullTests ?? shared(REPO_SETTINGS)?.[this.repoKey()]?.fullTests ?? "every";
  }

  setFullTests(mode, cx) {
    this.saveRepoSetting("fullTests", mode);
    cx.notify();
  }

  checkEvery() {
    return this.draft()?.checkEvery ?? shared(REPO_SETTINGS)?.[this.repoKey()]?.checkEvery ?? SUGGESTED_CHECK_EVERY;
  }

  setCheckEvery(n, cx, typed = true) {
    this.saveRepoSetting("checkEvery", n);
    if (typed) this.checkEveryField.set_value(String(n));
    cx.notify();
  }

  // The draft keeps the value for this drove, the repo settings for the next one.
  saveRepoSetting(name, value) {
    const all = shared(REPO_SETTINGS) ?? {};
    const key = this.repoKey();
    saveDraft(this.source.tab, { source: this.source, [name]: value });
    setShared(REPO_SETTINGS, { ...all, [key]: { ...all[key], [name]: value } });
  }

  merge() {
    return this.draft()?.merge === undefined ? "squash" : this.draft().merge;
  }

  close() {
    closeOverlay(props().overlay);
  }

  discard() {
    dropDraft(this.source.tab);
    this.close();
  }

  // --- The start -------------------------------------------------------------------------

  start(cx) {
    if (this.starting || this.folderError()) return;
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

  // Each task runs in a slot tab with its own author. The run tab keeps the tab's agent, or has only the run panel:
  // an author started there gets no task, so it shows an empty session.
  authorOfRun() {
    const src = this.source;
    if (this.author.tab) {
      if (!src.terminal) throw new Error("No agent runs in this tab.");
      return { terminal: src.terminal, tab: src.tab, argv: null };
    }

    const { agent, model } = this.author;
    return { terminal: null, tab: null, argv: reviewerArgv(agent, model?.id, this.effortOf("author")) };
  }

  // The repo's default branch, not the checked-out one: a checked-out feature branch can be merged and gone before the drove ends.
  async baseBranch() {
    const src = this.source;
    const git = (args) => exec("git", args, { cwd: src.cwd, on: src.machine });

    const head = await git(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
    if (head.code === 0 && head.stdout.trim()) return head.stdout.trim().replace(/^origin\//, "");

    const gh = await exec("gh", ["repo", "view", "--json", "defaultBranchRef", "-q", ".defaultBranchRef.name"], { cwd: src.cwd, on: src.machine });
    if (gh.code === 0 && gh.stdout.trim()) return gh.stdout.trim();

    const branch = await git(["branch", "--show-current"]);
    return branch.stdout.trim() || null;
  }

  async launch() {
    const src = this.source;
    const base = this.base ?? await this.baseBranch();
    if (!base) throw new Error("The repo has no default branch.");

    const { terminal, tab, argv } = this.authorOfRun();
    const a = this.author.agent;
    const authorAgent = { key: a.key, label: this.author.model?.name ?? a.name, icon: a.icon ?? "icons/agent.svg", tint: a.tint ?? true };
    const r = this.reviewer;
    const reviewer = {
      agent: { key: r.agent.key, run: r.agent.run, icon: r.agent.icon, tint: r.agent.tint, name: r.agent.name },
      model: r.model?.id ?? null,
      label: r.model?.name ?? r.agent.name,
      efforts: r.model?.efforts ?? [],
      effort: this.effortOf("reviewer"),
    };
    const orchestrator = { label: this.orchestrator.model.name, model: this.orchestrator.model.id, effort: this.effortOf("orchestrator") };

    const run = makeRun({
      source: { ...src, terminal, tab }, author: terminal, authorArgv: argv, authorAgent, reviewer, orchestrator,
      title: planTitle(this.draft().planBody, this.draft().planName),
      plan: this.draft().plan, goal: this.draft().goal, acceptance: this.draft().acceptance ?? [], tasks: this.tasks, base, parallel: this.parallel(), verifyLimit: this.testRuns(), checkEvery: this.fullTests() === "every" ? this.checkEvery() : this.fullTests() === "final" ? "final" : null, merge: this.merge(),
    });
    await exec("mkdir", ["-p", run.dir], { on: src.machine });
    addRun(run);
    dropDraft(src.tab);

    if (terminal) {
      const panel = await openRunPanel(run.id, terminal);
      updateRun(run.id, { panel });
      return;
    }

    const opened = await openRunTab(src.space, run.id);
    updateRun(run.id, { tab: opened.tab, panel: opened.panel });
  }

  // --- The view --------------------------------------------------------------------------

  // The agent select with the effort select of the role beside it.
  roleControl(role, select) {
    const efforts = this.effortsOf(role);
    const effort = efforts.length > 0
      ? effortSelect(this, `${role}-effort`, { efforts, current: this.effortOf(role), pick: (e, cx) => this.setRoleEffort(role, e, cx) }).w(130).flex_none()
      : null;

    return h_flex().gap(8).items_center()
      .child(v_flex().flex_1().min_w(0).child(select))
      .when(Boolean(effort), (el) => el.child(effort));
  }

  // The depth sets how strict the orchestrator is with each task. It changes no reasoning level.
  depthControl() {
    const t = theme();
    const all = this.allDepth();
    return h_flex().gap(8).items_center()
      .child(segmented("nr-depth", DEPTHS, all, (depth, cx) => this.setAllDepth(depth, cx)))
      .when(all === null, (el) => el.child(div().text_size(12.5).text_color(t.dim).child("Per task")));
  }

  fullTestsControl() {
    const t = theme();
    const mode = this.fullTests();
    const modes = [["merge", "Before each merge"], ["every", "Every N merges"], ["final", "At the end"]];

    return v_flex().gap(8)
      .child(h_flex().child(segmented("nr-full-tests", modes, mode, (m, cx) => this.setFullTests(m, cx))))
      .when(mode === "every", (el) => el.child(h_flex().gap(8).items_center()
        .child(stepper("nr-check-every", this.checkEveryField, this.checkEvery(), { min: 1, max: MAX_CHECK_EVERY }, (n, cx) => this.setCheckEvery(n, cx)))
        .child(div().text_size(12.5).text_color(t.muted).child("merged tasks"))));
  }

  settings() {
    const t = theme();
    const row = (title, control) => v_flex().gap(6).child(div().text_size(12.5).text_color(t.muted).child(title)).child(control);

    return v_flex().w(SETTINGS_WIDTH).flex_none().gap(18)
      .child(row("Author", this.roleControl("author", agentSelect(this, "author", {
        list: this.list, current: this.author, extra: [this.tabOption()].filter(Boolean), pick: (o, cx) => this.choose("author", o, cx),
      }))))
      .child(row("Reviewer", this.roleControl("reviewer", agentSelect(this, "reviewer", {
        list: this.list, current: this.reviewer, pick: (o, cx) => this.choose("reviewer", o, cx),
      }))))
      .child(row("Orchestrator", this.roleControl("orchestrator", agentSelect(this, "orchestrator", {
        list: this.orchestratorList(), current: this.orchestrator, pick: (o, cx) => this.choose("orchestrator", o, cx),
      }))))
      .when(Boolean(this.tasks?.length) && !this.splitting(), (el) => el.child(row("Review depth", this.depthControl())))
      .child(row("Tasks at once", stepper("nr-parallel", this.slots, this.parallel(), { min: 1, max: MAX_PARALLEL }, (n, cx) => this.setParallel(n, cx))))
      .child(row("Test runs at once", stepper("nr-test-runs", this.testRunsField, this.testRuns(), { min: 1, max: MAX_PARALLEL }, (n, cx) => this.setTestRuns(n, cx))))
      .child(row("Full test set", this.fullTestsControl()))
      .child(row("After approval", toggle("nr-merge", Boolean(this.merge()), "Squash and merge", (on, cx) => {
        saveDraft(this.source.tab, { source: this.source, merge: on ? "squash" : null });
        cx.notify();
      })));
  }

  progress() {
    const t = theme();
    const seconds = Math.round((Date.now() - (this.draft()?.started ?? Date.now())) / 1000);
    const { steps, titles, writing } = this.activity;
    const now = writing ? "Writes the tasks" : (steps.at(-1) ?? "Reads the plan");
    const done = writing ? steps : steps.slice(0, -1);

    const step = (text, i) => div().id(`nr-step-${i}`).truncate().text_size(12.5).text_color(t.dim).child(text);
    const title = (text, i) => h_flex().id(`nr-new-${i}`).gap(10).px(12).py(7).border_b(1).border_color(t.border)
      .child(div().w(22).flex_none().text_size(12.5).text_color(t.dim).child(String(i + 1)))
      .child(div().flex_1().min_w(0).truncate().text_size(13).child(text));

    return v_flex().id("nr-progress").flex_1().min_h(0).overflow_y_scrollbar()
      .child(v_flex().gap(6).px(16).py(14).border_b(1).border_color(t.border)
        .children(done.slice(-STEPS_SHOWN).map(step))
        .child(h_flex().gap(8).items_center()
          .child(svg("mods/workspace-chrome/spinner.svg").size(13).text_color(t.working).spin(900))
          .child(div().flex_1().min_w(0).truncate().text_size(13).child(now))
          .child(div().flex_none().text_size(12.5).text_color(t.dim)
            .child(`${optionText(this.orchestrator ?? { label: ORCHESTRATOR.label })} · ${seconds} s`))))
      .children(titles.map(title));
  }

  taskRow(task) {
    const t = theme();
    return h_flex().id(`nr-task-${task.n}`).gap(10).px(12).py(8).items_center().border_b(1).border_color(t.border)
      .child(div().w(22).flex_none().text_size(12.5).text_color(t.dim).child(String(task.n)))
      .child(div().id(`nr-title-${task.n}`).flex_1().min_w(0).truncate().text_size(13).tooltip(task.body || task.title).child(task.title))
      .child(segmented(`nr-depth-${task.n}`, DEPTHS, task.effort, (depth, cx) => this.setDepth(task, depth, cx)));
  }

  preview() {
    const t = theme();
    const splitting = this.splitting();
    const pane = this.pane ?? (this.tasks || splitting ? "tasks" : "plan");
    const taskCount = this.tasks?.length ? `Tasks · ${this.tasks.length}` : "Tasks";

    let body;
    if (pane === "plan") {
      body = v_flex().flex_1().min_h(0).p(12)
        .child(Textarea.new(this.planBox).size_full().text_size(13).text_color(t.foreground));
    } else if (splitting) {
      body = this.progress();
    } else if (this.tasks?.length) {
      body = v_flex().id("nr-tasks").flex_1().min_h(0).overflow_y_scrollbar().children(this.tasks.map((task) => this.taskRow(task)));
    } else {
      body = v_flex().flex_1().items_center().justify_center().text_size(13).text_color(t.muted)
        .child("Split the plan to see its tasks.");
    }

    return v_flex().flex_1().min_w(0).h_full().min_h(0).rounded(10).border_1().border_color(t.border).bg(t.background)
      .child(h_flex().h(44).px(10).gap(8).items_center().border_b(1).border_color(t.border)
        .child(segmented("nr-pane", [["plan", "Plan"], ["tasks", taskCount]], pane, (v, cx) => {
          this.pane = v;
          cx.notify();
        }))
        .child(div().flex_1())
        .when(pane === "plan", (el) => el
          .when(Boolean(this.planName), (el) => el.child(div().max_w(260).truncate().text_size(12.5).text_color(t.dim).child(this.planName)))
          .child(div().id("nr-open").px(6).text_size(12.5).text_color(t.accent).cursor_pointer()
            .hover((s) => s.underline())
            .on_click((_e, cx) => this.browse(cx))
            .child("Open a file…")))
        .when(pane === "tasks" && Boolean(this.tasks?.length) && !splitting, (el) => el
          .child(button("nr-resplit", "Split again", {}, (_e, cx) => this.split(cx)))))
      .child(body);
  }

  render() {
    const t = theme();
    const splitting = this.splitting();
    const error = this.folderError() ?? this.error ?? this.draft()?.error;
    const hasTasks = Boolean(this.tasks?.length) && !splitting;
    const agentsReady = Boolean(this.author && this.reviewer && this.orchestrator);
    const into = this.base ? ` into ${this.base}` : "";
    const summary = hasTasks ? `${this.tasks.length} PRs${into} · ${this.parallel()} at once` : "";

    const primary = hasTasks
      ? button("nr-start", this.starting ? "Starting…" : "Start the drove", { primary: true, enabled: agentsReady && !this.starting && !this.folderError() }, (_e, cx) => this.start(cx))
      : button("nr-split", splitting ? "Splitting…" : "Split the plan", { primary: true, enabled: this.planReady() && !splitting && !this.folderError() }, (_e, cx) => this.split(cx));

    return v_flex().id("new-run").size_full().min_h(0).p(20).gap(16).bg(t.popover).text_color(t.foreground).text_size(13.5)
      .child(v_flex().gap(4)
        .child(h_flex().gap(8).items_center()
          .child(svg("mods/review/icons/drove.svg").size(17).text_color(t.muted))
          .child(div().text_size(16).font_semibold().child("New drove"))
          .child(div().flex_1())
          .child(div().id("nr-minimize").size(28).flex_none().flex().items_center().justify_center().rounded(6)
            .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(this.draft() ? "Minimize. The draft and the split stay." : "Close")
            .on_click(() => this.close())
            .child(svg("mods/workspace-chrome/minus.svg").size(16))))
        .child(div().text_size(13).text_color(t.muted).child("Each task of the plan becomes a PR that a reviewer from another model reviews.")))
      .child(h_flex().flex_1().min_h(0).gap(20).items_stretch()
        .child(this.settings())
        .child(this.preview()))
      .when(Boolean(error), (el) => el.child(div().text_size(13).text_color(t.blocked).child(error)))
      .child(h_flex().gap(8).items_center()
        .child(div().flex_1().text_size(12.5).text_color(t.muted).child(summary))
        .when(Boolean(this.draft()), (el) => el.child(button("nr-discard", "Discard", {}, () => this.discard())))
        .child(primary));
  }
}

NewRun.prototype.listKey = Launch.prototype.listKey;
