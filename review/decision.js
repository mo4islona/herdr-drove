import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, props, closeOverlay, notify } from "herdr";
import { runById, resolve } from "./run.js";
import { choicesOf } from "./panel.js";
import { button } from "./ui.js";

// The orchestrator's report on a task that needs the person, wide enough for its tables, with the choices.
// Props: { id, n, overlay }: the run and the task.
export class Decision {
  init() {
    const p = props();
    this.id = p.id;
    this.n = p.n;
    this.overlay = p.overlay;
    this.busy = false;
  }

  task() {
    return runById(this.id)?.tasks.find((t) => t.n === this.n);
  }

  close() {
    if (this.overlay) closeOverlay(this.overlay);
  }

  act(run, task, action, cx) {
    if (this.busy) return;
    this.busy = true;
    cx.notify();

    cx.spawn(async (cx) => {
      try {
        await resolve(run, task, action);
        this.close();
      } catch (e) {
        notify({ title: "Drove: the decision failed", body: String(e?.message ?? e), level: "error" });
      }
      this.busy = false;
      cx.notify();
    });
  }

  render(_cx) {
    const t = theme();
    const run = runById(this.id);
    const task = this.task();
    const open = task?.state === "needs" && Boolean(task.needs?.report);
    const pr = task?.pr ? ` · PR #${task.pr}` : "";

    const body = open
      ? v_flex().gap(14)
        .child(TextView.markdown(`dc-report-${this.n}`, task.needs.report).selectable(true))
        .when(Boolean(task.needs.note), (el) => el.child(v_flex().gap(6).pt(6)
          .child(div().text_size(12).text_color(t.muted).child("The note to the author"))
          .child(div().px(12).py(10).rounded(8).bg(t.chrome).text_size(13).child(TextView.markdown(`dc-note-${this.n}`, task.needs.note).selectable(true)))))
      : div().text_size(13).text_color(t.muted).child("This task does not wait for you now.");

    const choices = open ? choicesOf(run, task) : [];

    return v_flex().id("decision").size_full().min_h(0).p(18).gap(12).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().truncate().child(`Task ${this.n}${pr} · ${task?.title ?? ""}`))
      .child(v_flex().id("dc-scroll").flex_1().min_h(0).px(16).py(12).rounded(9).border_1().border_color(t.border)
        .bg(t.background).overflow_y_scrollbar().child(body))
      .child(h_flex().gap(8).flex_wrap()
        .children(choices.map(([action, text, primary]) => button(`dc-${action}`, this.busy ? "…" : text,
          { primary: Boolean(primary), enabled: !this.busy }, (_e, cx) => this.act(run, task, action, cx))))
        .child(div().flex_1())
        .child(button("dc-close", "Close", {}, () => this.close())));
  }
}
