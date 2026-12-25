import { div } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, props, closeOverlay, readTextFile, run } from "herdr";
import { jobs, dropJob, updateJob, template, targetVars, reviewers, defaultReviewer, reviewerArgv } from "./jobs.js";
import { openAuthor, sendText } from "./start.js";
import { phase, isLive, tabOf, turnAfterSend } from "./state.js";
import { button } from "./ui.js";

// The approval: read the review, then send it to the author agent or end the review.
// With no live author (a cold start), a new agent from another family than the reviewer gets it.
export class Result {
  init(cx) {
    this.id = props().id;
    this.markdown = "";

    cx.spawn(async (cx) => {
      const job = this.job();
      this.markdown = (job && (await readTextFile(job.file, { on: job.machine }))) ?? "";
      cx.notify();
    });
    cx.spawn(async (cx) => {
      const job = this.job();
      if (!job) return;
      this.author = defaultReviewer(await reviewers(job.machine), job.reviewer.family);
      cx.notify();
    });
  }

  job() {
    return jobs().find((j) => j.id === this.id);
  }

  close() {
    closeOverlay(props().overlay);
  }

  // The live author gets the review in its session; else a new author starts with it.
  async deliver(job, live) {
    const text = await template("handback", { file: job.file, reviewer: job.reviewer.label, ...targetVars(job.pr, { author: true }) });

    if (live) {
      const handedTurn = turnAfterSend(job.source.terminal);
      await sendText(job.source.terminal, text, job.file);
      return { source: job.source, handedTurn };
    }

    const argv = reviewerArgv(this.author, this.author.model, this.author.effort);
    const out = await openAuthor(job, `Fix · ${this.author.name}`, argv, text);
    const source = { ...job.source, terminal: out.terminal, tab: out.tab, program: this.author.name, tabName: out.tabName };
    return { source, handedTurn: 0, handback: out.handback, handedAt: Date.now() };
  }

  send(job, live, cx) {
    if (this.sending) return;
    this.sending = true;
    this.error = null;
    cx.notify();

    cx.spawn(async (cx) => {
      let handback;
      try {
        handback = await this.deliver(job, live);
      } catch (e) {
        this.error = String(e?.message ?? e);
        this.sending = false;
        cx.notify();
        return;
      }

      // The loop goes on: when the author stops, the button offers a re-review.
      updateJob(job.id, handback);
      run("tab.select", { id: handback.source.tab });
      this.close();
    });
  }

  showReviewer(job) {
    run("tab.select", { id: tabOf(job.terminal, job.tab) });
    run("pane.focus", { terminal: job.terminal });
    this.close();
  }

  render(cx) {
    const t = theme();
    const job = this.job();

    // The reviewer pane can close while this dialog is open.
    if (!job || phase(job, true) === "gone") {
      return v_flex().size_full().p(18).gap(16).bg(t.popover).text_color(t.foreground)
        .child(div().text_size(13).child("This review is gone."))
        .child(h_flex().justify_end().child(button("rs-close", "Close", {}, () => this.close())));
    }

    const live = isLive(job.source.terminal);
    const canSend = (live || Boolean(this.author)) && !this.sending;
    let sendText = live ? `Send to “${job.source.tabName}”` : `Start ${this.author?.name ?? "an agent"} with it`;
    if (this.sending) sendText = "Sending…";
    const pr = job.pr ? `#${job.pr.number} · ` : "";

    return v_flex().id("review-result").size_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .child(div().text_size(15).font_semibold().truncate().child(`Review of “${job.source.tabName}” · round ${job.round}`))
      .child(div().pt(4).pb(12).text_size(12).text_color(t.muted).child(`${pr}By ${job.reviewer.label} · ${job.file}`))
      .child(v_flex().id("rs-scroll").flex_1().min_h(0).px(12).py(10).rounded(9).border_1().border_color(t.border)
        .bg(t.background).overflow_y_scrollbar()
        .child(TextView.markdown("rs-md", this.markdown || "Loading…").selectable(true)))
      .when(!live, (el) => el.child(div().pt(8).text_size(12).text_color(t.dim)
        .child("The author session is gone. A new agent starts in a new tab and applies the fixes.")))
      .when(Boolean(this.error), (el) => el.child(div().pt(8).text_size(12).text_color(t.blocked).child(this.error)))
      .child(h_flex().pt(16).gap(8)
        .child(button("rs-end", "End review", {}, () => { dropJob(job.id); this.close(); }))
        .child(button("rs-open", "Show reviewer", {}, () => this.showReviewer(job)))
        .child(div().flex_1())
        .child(button("rs-send", sendText, { primary: true, enabled: canSend }, (_e, cx) => this.send(job, live, cx))));
  }
}
