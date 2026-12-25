import { div, svg } from "gpui-kit";
import { v_flex, h_flex, TextView } from "gpui-base";
import { theme, props, closeOverlay, readTextFile } from "herdr";
import { runById, fileOf, PRESETS } from "./run.js";
import { button } from "./ui.js";

// The reviews of one drove task as one thread per finding: what the reviewer found, what the author answered,
// and what the reviewer saw in the next round. Props: { id, n, round, overlay }: the run, the task, the last finished round.

const OPEN = new Set(["new", "kept"]);
const SEVERITY = ["bug", "complexity", "reuse", "comment", "nit"];

// Background and text of each severity chip.
const CHIP = {
  bug: ["#4a2a2c", "#f2a7a7"],
  complexity: ["#4a3b22", "#e8c27a"],
  reuse: ["#23344a", "#8cc4f5"],
  comment: ["#3a2d4a", "#c7a8f0"],
  nit: ["#33373f", "#aab1bc"],
};
const FIXED = "#6cc08b";
const KEPT = "#e5b350";

// A bug also shows its impact; reviews from before the impact field have none.
function chip(severity, impact) {
  const [bg, fg] = CHIP[severity] ?? CHIP.nit;
  const text = severity === "bug" && impact ? `bug · ${impact}` : severity ?? "finding";
  return div().flex_none().px(7).rounded(9).text_size(12).bg(bg).text_color(fg).child(text);
}

// The state of a finding, or of an author answer: fixed, rejected, or still open.
function mark(state) {
  const t = theme();
  if (state === "fixed") return svg("mods/workspace-chrome/circle-check.svg").size(14).flex_none().text_color(FIXED);
  if (state === "accepted" || state === "rejected") return svg("mods/workspace-chrome/x.svg").size(14).flex_none().text_color(t.muted);
  const color = state === "kept" ? KEPT : t.dim;
  return div().size(12).m(1).flex_none().rounded(6).border_1().border_color(color);
}

// "accepted" is the reviewer's word for a rejection that holds.
const STATE_TEXT = { new: "open", kept: "kept open", fixed: "fixed", accepted: "rejected" };

const IMPACT = ["high", "medium", "low"];

// Bugs first, high impact first; then the other severities.
function rank(f) {
  const i = SEVERITY.indexOf(f.severity);
  const severity = i < 0 ? SEVERITY.length : i;
  const j = IMPACT.indexOf(f.impact);
  return severity * 10 + (j < 0 ? IMPACT.length : j);
}

// One pass over a review: the text for each finding, from its own section, else from the last cell of its table row.
function sectionsOf(markdown) {
  const sections = new Map();
  const rows = new Map();
  let id = null;
  let lines = [];
  const close = () => {
    if (id) sections.set(id, lines.join("\n").trim());
    id = null;
    lines = [];
  };

  for (const line of markdown.split("\n")) {
    if (/^#{1,4}\s/.test(line)) {
      close();
      id = /^#{1,4}\s+(F\d+)\b/.exec(line)?.[1] ?? null;
      continue;
    }
    if (id) lines.push(line);

    const row = /^\|\s*(F\d+)\s*\|/.exec(line);
    if (row) rows.set(row[1], line.split("|").map((c) => c.trim()).filter(Boolean).at(-1) ?? "");
  }
  close();

  for (const [key, text] of rows) if (!sections.has(key)) sections.set(key, text);
  return sections;
}

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function link(id, text, action) {
  return div().id(id).flex_none().text_size(12.5).text_color(theme().accent).cursor_pointer()
    .hover((s) => s.underline()).on_click(action).child(text);
}

// Each later review lists every earlier finding again. A closed finding that stays closed adds nothing,
// so the thread keeps only the first report and each change of status.
// `context`: what the author got in each fix round, and which severities block the task.
function threads(rounds, last, rulings, decisions, context) {
  const byId = new Map();

  for (let r = 1; r <= last; r++) {
    const data = rounds.get(r);
    if (!data) continue;

    for (const f of data.findings) {
      const thread = byId.get(f.id) ?? { id: f.id, entries: [] };
      const changed = thread.status !== f.status;
      const stillClosed = !changed && !OPEN.has(f.status);

      if (!stillClosed) {
        const first = thread.entries.length === 0;
        const label = first ? `Reviewer · round ${r}` : `Reviewer · round ${r} · ${STATE_TEXT[f.status] ?? f.status}`;
        thread.entries.push({ label, text: data.sections.get(f.id) ?? "", state: first ? null : f.status });
      }

      const answer = data.reply.get(f.id);
      if (answer) thread.entries.push({ label: `Author · ${answer.action}`, text: answer.reason ?? "", state: answer.action });

      // A round with a fix and no answer for an open finding: say if the author got it at all.
      const fixRound = data.reply.size > 0;
      if (!answer && fixRound && OPEN.has(f.status)) {
        const sent = context.sent?.[r];
        const got = sent ? sent.includes(f.id) : context.blocks(f.severity);
        const why = sent ? "" : `: ${f.severity} does not block a ${context.label} task`;
        thread.entries.push({ label: "Author", text: got ? "No answer to this finding." : `Not sent to the author${why}.` });
      }

      Object.assign(thread, {
        title: f.title ?? thread.title,
        severity: f.severity ?? thread.severity,
        impact: f.impact ?? thread.impact,
        status: f.status,
        where: f.where ?? thread.where,
      });
      byId.set(f.id, thread);
    }
  }

  for (const ruling of rulings) {
    byId.get(ruling.id)?.entries.push({ label: `Arbiter · ${ruling.ruling} is right`, text: ruling.reason ?? "" });
  }

  if (context.approved) {
    for (const thread of byId.values()) {
      if (OPEN.has(thread.status)) thread.entries.push({ label: "Approved", text: "The task was approved with this finding open." });
    }
  }

  // The person's decisions name their findings, as in "The author is right: F18, F19".
  for (const d of decisions) {
    const [what] = d.text.split(":");
    for (const id of d.text.match(/\bF\d+\b/g) ?? []) byId.get(id)?.entries.push({ label: "You", text: what });
  }

  const number = (t) => Number(t.id.replace(/\D/g, "")) || 0;
  const all = [...byId.values()];
  const open = all.filter((t) => OPEN.has(t.status)).sort((a, b) => rank(a) - rank(b) || number(a) - number(b));
  const closed = all.filter((t) => !OPEN.has(t.status)).sort((a, b) => rank(a) - rank(b) || number(a) - number(b));
  return { open, closed };
}

export class Reviews {
  init(cx) {
    const { id, n, round } = props();
    this.round = round;
    this.rounds = new Map();
    this.opened = new Set();
    this.full = false;
    this.filter = "all";

    cx.spawn(async (cx) => {
      const run = runById(id);
      const task = run?.tasks.find((t) => t.n === n);
      if (!task) return;

      const read = (name) => readTextFile(fileOf(run, task, name), { on: run.machine }).catch(() => null);
      for (let r = 1; r <= round; r++) {
        const [md, review, reply] = await Promise.all([read(`r${r}.md`), read(`r${r}.json`), read(`r${r}-reply.json`)]);
        const answers = parse(reply)?.findings ?? [];
        this.rounds.set(r, {
          md: md ?? "",
          sections: sectionsOf(md ?? ""),
          findings: parse(review)?.findings ?? [],
          reply: new Map(answers.map((f) => [f.id, f])),
        });
      }
      this.loaded = true;
      cx.notify();
    });
  }

  toggle(key, cx) {
    if (this.opened.has(key)) this.opened.delete(key);
    else this.opened.add(key);
    cx.notify();
  }

  roundPicker(last) {
    const t = theme();
    const chip = (r) => {
      const active = r === this.round;
      return div().id(`rr-${r}`).h(26).px(9).flex().items_center().rounded(6).text_size(12.5).cursor_pointer()
        .when(active, (el) => el.bg(t.raised).border_1().border_color(t.input).text_color(t.foreground))
        .when(!active, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
        .on_click((_e, cx) => {
          this.round = r;
          cx.notify();
        })
        .child(String(r));
    };

    return h_flex().gap(2).items_center().flex_none()
      .child(div().pr(6).text_size(12.5).text_color(t.muted).child("Round"))
      .children(Array.from({ length: last }, (_, i) => chip(i + 1)));
  }

  entry(thread, e, i) {
    const t = theme();
    return v_flex().gap(3).pl(12).border_l(2).border_color(t.border)
      .child(h_flex().gap(6).items_center()
        .when(Boolean(e.state), (el) => el.child(mark(e.state)))
        .child(div().text_size(12).text_color(t.dim).child(e.label)))
      .when(Boolean(e.text), (el) => el.child(TextView.markdown(`te-${thread.id}-${i}`, e.text).selectable(true)));
  }

  thread(thread) {
    const t = theme();
    const shown = this.opened.has(thread.id);
    const closed = !OPEN.has(thread.status);

    return v_flex().gap(8).py(4)
      .child(h_flex().id(`th-${thread.id}`).gap(10).px(8).py(3).items_center().min_w(0).rounded(6).cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.toggle(thread.id, cx))
        .child(div().id(`tm-${thread.id}`).flex_none().tooltip(STATE_TEXT[thread.status] ?? thread.status).child(mark(thread.status)))
        .child(div().w(32).flex_none().text_size(12.5).text_color(t.dim).child(thread.id))
        .child(div().flex_1().min_w(0).text_size(13).text_color(closed ? t.muted : t.foreground)
          .when(!shown, (el) => el.truncate())
          .child(thread.title ?? ""))
        .child(chip(thread.severity, thread.impact)))
      .when(shown, (el) => el.child(v_flex().gap(10).pl(50).pr(8).pb(6).text_size(12.5)
        .when(Boolean(thread.where), (el) => el.child(div().text_color(t.dim).child(thread.where)))
        .children(thread.entries.map((e, i) => this.entry(thread, e, i)))));
  }

  findings(task, last) {
    const t = theme();
    // A render must stay fast: the threads change only with a new ruling or decision.
    const key = `${task?.history?.length ?? 0}:${task?.state}:${task?.step}`;
    if (this.threadsKey !== key) {
      const preset = PRESETS[task?.effort] ?? PRESETS.standard;
      const approved = task?.state === "approved" || task?.step === "verify-wait" || task?.step === "verify";
      const context = { sent: task?.sent, label: preset.label, blocks: (s) => preset.block.includes(s), approved };
      this.threadsKey = key;
      this.threads = threads(this.rounds, last, task?.decision?.rulings ?? [], (task?.history ?? []).filter((h) => h.kind === "you"), context);
    }
    const { open, closed } = this.threads;
    const lists = { all: [...open, ...closed], open, closed };

    return v_flex().gap(2)
      .children(lists[this.filter].map((th) => this.thread(th)))
      .when(lists[this.filter].length === 0, (el) => el.child(div().py(6).text_size(13).text_color(t.muted).child("No findings here.")));
  }

  // All, open or closed findings, with the count of each.
  switcher() {
    const t = theme();
    const { open, closed } = this.threads ?? { open: [], closed: [] };
    const options = [["all", "All", open.length + closed.length], ["open", "Open", open.length], ["closed", "Closed", closed.length]];

    return h_flex().gap(2).p(2).rounded(8).bg(t.background).flex_none()
      .children(options.map(([key, text, count]) => {
        const active = this.filter === key;
        return h_flex().id(`rv-filter-${key}`).h(26).px(10).gap(6).items_center().rounded(6).text_size(12.5).cursor_pointer()
          .when(active, (el) => el.bg(t.raised).text_color(t.foreground))
          .when(!active, (el) => el.text_color(t.muted).hover((s) => s.text_color(t.foreground)))
          .on_click((_e, cx) => {
            this.filter = key;
            cx.notify();
          })
          .child(text)
          .child(div().text_color(t.dim).child(String(count)));
      }));
  }

  render() {
    const t = theme();
    const { id, n, round } = props();
    const task = runById(id)?.tasks.find((x) => x.n === n);
    const title = `Task ${n}${task?.pr ? ` · PR #${task.pr}` : ""}`;

    let body = div().text_size(13).text_color(t.muted).child("Loading…");
    if (this.loaded && this.full) {
      const md = this.rounds.get(this.round)?.md;
      body = TextView.markdown(`rv-md-${this.round}`, md || "The review file is empty.").selectable(true);
    } else if (this.loaded) {
      body = this.findings(task, round);
    }

    return v_flex().id("reviews").size_full().min_h(0).p(18).gap(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().gap(12).items_center().h(28)
        .child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(title))
        .when(this.full, (el) => el.child(this.roundPicker(round)))
        .when(!this.full && this.loaded, (el) => el.child(this.switcher())))
      .child(v_flex().id("rv-scroll").flex_1().min_h(0).overflow_y_scrollbar().pr(6).child(body))
      .child(h_flex().gap(8).items_center()
        .child(link("rv-full", this.full ? "Findings" : "Full text", (_e, cx) => {
          this.full = !this.full;
          cx.notify();
        }))
        .child(div().flex_1())
        .child(button("rv-close", "Close", {}, () => closeOverlay(props().overlay))));
  }
}
