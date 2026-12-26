import { div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, ScrollHandle } from "gpui-base";
import { theme, props, closeOverlay, exec, appHome, shared, setShared } from "herdr";
import { DIR, reviewers, reviewerArgv, defaultReviewer, addJob, template, pullRequests, targetVars } from "./jobs.js";
import { openReviewer } from "./start.js";
import { button, label } from "./ui.js";
import { reviewerSelect, effortSelect, reviewerOptions, prSelect, prOptions } from "./picker.js";

// The last reviewer for each author family, so the next review starts with the same choice.
const LAST_REVIEWER = "review.last-reviewer";

// The dialog: pick a PR, a reviewer (agent and model) and an effort, adjust the prompt, start the review.
export class Launch {
  init(cx) {
    this.source = props().source;
    this.list = [];
    this.id = Date.now().toString(36);
    this.file = `${DIR}/${this.id}-r1.md`;
    this.prompt = TextareaState.new({ rows: 12 });
    this.prs = null;
    this.pr = null;
    this.branch = "";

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

    cx.spawn(async (cx) => {
      try {
        ({ prs: this.prs, branch: this.branch } = await pullRequests(this.source.cwd, this.source.machine));
      } catch (e) {
        this.prs = [];
        this.prError = String(e?.message ?? e);
      }
      this.pr = this.prs.find((p) => p.current) ?? null;
      await this.fillPrompt();
      cx.notify();
    });
    cx.spawn(async (cx) => {
      this.list = await reviewers(this.source.machine);
      const last = (shared(LAST_REVIEWER) ?? {})[this.source.family ?? ""];
      const lastAgent = this.list.find((a) => a.key === last?.key);
      const first = defaultReviewer(this.list, this.source.family);
      if (lastAgent) this.pickAgent(lastAgent, last.model, last.effort);
      else if (first) this.pickAgent(first, first.model, "medium");
      cx.notify();
    });
  }

  pickAgent(agent, model, effort) {
    this.agent = agent;
    this.pickModel(model ?? agent.models[0]?.id, effort);
  }

  // Keep the effort when the new model supports it.
  pickModel(id, effort = this.effort) {
    this.model = this.agent.models.find((m) => m.id === id) ?? this.agent.models[0] ?? null;
    const efforts = this.model?.efforts ?? [];
    this.effort = [effort, "medium", efforts[0]].find((e) => efforts.includes(e)) ?? null;
  }

  // A new PR rewrites the prompt: edits to the old one are lost.
  async fillPrompt() {
    this.prompt.set_value(await template("prompt", { file: this.file, ...targetVars(this.pr) }));
  }

  pickPr(pr, cx) {
    this.pr = pr;
    this.closeMenu(cx);
    cx.spawn(async (cx) => {
      await this.fillPrompt();
      cx.notify();
    });
  }

  toggleMenu(name, cx) {
    if (this.menu === name) {
      this.closeMenu(cx);
      return;
    }

    this.menu = name;
    if (name === "reviewer" || name === "pr") {
      this.search.set_value("");
      this.query = "";
      const current = name === "pr"
        ? prOptions(this, "").indexOf(this.pr)
        : reviewerOptions(this.list, "").findIndex((o) => o.agent === this.agent && o.model?.id === this.model?.id);
      this.highlight = Math.max(0, current);
      this.search.focus();
    }
    cx.notify();
  }

  closeMenu(cx) {
    this.menu = null;
    this.search.blur();
    cx.notify();
  }

  pickOption(o, cx) {
    if (o.agent === this.agent) this.pickModel(o.model?.id);
    else this.pickAgent(o.agent, o.model?.id);
    this.closeMenu(cx);
  }

  listKey(e, options, pick, cx) {
    const last = options.length - 1;

    if (e.key === "escape") this.closeMenu(cx);
    else if (e.key === "down") this.highlight = Math.min(last, this.highlight + 1);
    else if (e.key === "up") this.highlight = Math.max(0, this.highlight - 1);
    else if (e.key === "enter" && this.highlight <= last) pick(options[this.highlight], cx);
    else return;

    cx.stop_propagation();
    cx.notify();
  }

  start(cx) {
    if (this.starting || !this.agent) return;
    this.starting = true;
    this.error = null;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        await this.launch();
        closeOverlay(props().overlay);
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.starting = false;
        cx.notify();
      }
    });
  }

  async launch() {
    const src = this.source;
    const parts = [this.agent.name, this.model?.name, this.effort].filter(Boolean);
    const reviewer = {
      label: parts.join(" · "),
      short: this.model?.name ?? this.agent.name,
      family: this.agent.family,
      argv: reviewerArgv(this.agent, this.model?.id, this.effort),
    };
    await exec("mkdir", ["-p", DIR], { on: src.machine });
    const last = { key: this.agent.key, model: this.model?.id ?? null, effort: this.effort };
    setShared(LAST_REVIEWER, { ...shared(LAST_REVIEWER), [src.family ?? ""]: last });

    const opened = await openReviewer(src, `Review · ${reviewer.short}`, reviewer.argv, this.prompt.value());

    addJob({
      id: this.id,
      round: 1,
      file: this.file,
      machine: src.machine,
      reviewer,
      source: src,
      pr: this.pr,
      handedTurn: null,
      ...opened,
    });
  }

  render(cx) {
    const t = theme();
    const src = this.source;
    const running = src.program
      ? `Running now: ${src.program}. The review goes back to it when you approve.`
      : "No agent runs in this tab. After you approve, a new agent applies the fixes.";
    const editTemplate = () => exec("open", ["-t", `${appHome()}/mods/review/prompt.md`]);

    return v_flex().id("review-launch").size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().truncate().child(`Review “${src.tabName}”`))
      .child(div().pt(4).text_size(12).text_color(t.muted).child(running))

      .child(label("Pull request"))
      .child(prSelect(this))
      .when(Boolean(this.prError), (el) => el.child(div().pt(6).text_size(11.5).text_color(t.dim).child(`No PR list: ${this.prError}`)))

      .child(label("Reviewer"))
      .child(h_flex().gap(8)
        .child(reviewerSelect(this).flex_1())
        .when((this.model?.efforts ?? []).length > 0, (el) => el.child(effortSelect(this).w(150))))

      .child(h_flex().items_end()
        .child(div().flex_1().child(label("Prompt")))
        .child(div().id("edit-template").pb(6).text_size(11.5).text_color(t.accent).cursor_pointer()
          .hover((s) => s.opacity(0.8)).on_click(editTemplate).child("Edit template")))
      .child(Textarea.new(this.prompt).px(10).py(8).rounded(9).border_1().border_color(t.input)
        .bg(t.background).text_size(12.5).text_color(t.foreground))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.error)))
      .child(div().flex_1())
      .child(h_flex().pt(16).gap(8).justify_end()
        .child(button("rv-cancel", "Cancel", {}, () => closeOverlay(props().overlay)))
        .child(button("rv-start", this.starting ? "Starting…" : "Start review",
          { primary: true, enabled: !this.starting && Boolean(this.agent) }, (_e, cx) => this.start(cx))));
  }
}
