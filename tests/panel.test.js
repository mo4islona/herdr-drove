import { beforeEach, expect, it, vi } from "vitest";
import { host, resetHost } from "herdr";
import { RunPanel } from "../review/panel.js";
import { updateRun } from "../review/run.js";
import { drove } from "./fake/drove.js";

let d;
beforeEach(() => {
  resetHost();
  d = drove([{}, {}, {}]);
  updateRun(d.now().id, {
    slots: [
      { k: 1, tab: "slot-1", panel: "panel-1", author: "a1" },
      { k: 2, tab: "slot-2", panel: "panel-2", author: "a2" },
    ],
  });
  d.set({ state: "approved", slot: 1 }, 1);
  d.set({ state: "active", step: "write", slot: 2 }, 3);
  host.panes.push({ pane: "panel-1", tab: "slot-1" }, { pane: "panel-2", tab: "slot-2" });
});

const show = (tab) => { host.spaces = [{ active: true, tabs: [{ id: tab, active: true }] }]; };

function open() {
  host.props = { id: d.now().id };
  const view = new RunPanel();
  const cx = { notify() {}, spawn() {}, timer: { every() {} } };
  view.init(cx);

  const scrolled = [];
  view.scroll = { scroll_to_item: (row) => scrolled.push(row) };
  return { view, render: () => view.render(cx), scrolled };
}

it("goes to the task of the slot when the slot tab shows", () => {
  show("slot-2");
  const panel = open();

  panel.render();
  expect(panel.scrolled).toEqual([2]);
});

it("goes there once per showing, so the person can scroll away", () => {
  show("slot-2");
  const panel = open();
  panel.render();
  panel.render();
  expect(panel.scrolled).toEqual([2]);

  show("other-tab");
  panel.render();
  show("slot-2");
  panel.render();
  expect(panel.scrolled).toEqual([2, 2]);
});

it("stays where it is in a slot tab with no task in work", () => {
  show("slot-1");
  const panel = open();

  panel.render();
  expect(panel.scrolled).toEqual([]);
});

it("keeps its splits in a run tab that holds only the panel", () => {
  updateRun(d.now().id, { author: null, tab: "run-tab", panel: "panel-run" });
  host.panes.push({ pane: "panel-run", tab: "run-tab", terminal: null, mod: "review" });
  show("run-tab");

  const panel = open();
  panel.view.width = 900;
  expect(() => panel.render()).not.toThrow();
});

it("shows only the total time until the user asks for details", async () => {
  const { textsOf } = await import("gpui-kit");
  d.set({ step: "verify-wait", round: 3, maxRounds: 15, started: Date.now() - 2760000,
    history: [{ kind: "write", at: Date.now() - 840000, text: "Draft PR created" }] }, 3);
  const { view } = open();
  const row = () => textsOf(view.row(d.now(), d.task(3))).join(" ");
  expect(row()).toContain("46 min");
  expect(row()).toContain("Tests queued");
  expect(row()).not.toMatch(/Round 3|Writing|Draft PR created/);
  view.opened.add(3);
  expect(row()).not.toContain("Draft PR created");
  view.opened.add("brief-3");
  view.opened.add("log-3");
  expect(row()).toContain("Round 3 of 15");
  expect(row()).toContain("Draft PR created");
});

it("shows the review trend and expands one decision at a time", async () => {
  const { click, textsOf } = await import("gpui-kit");
  const history = [15, 10, 4].flatMap((n, i) => [
    { kind: "review", text: `Round ${i+1}: ${n} open findings` },
    { kind: "decision", text: `Decision for round ${i+1}` },
    { kind: "fix", text: `${n} fixed, 0 rejected` },
  ]);
  d.set({ step: "review", round: 4, history }, 3);
  const { view } = open();
  const body = () => view.history(d.task(3));
  expect(textsOf(body()).join(" ")).toBe("Findings 15 → 10 → 4 Activity");
  expect(textsOf(body()).join(" ")).not.toMatch(/Rejected|Decision/);
  click(body(), "round-3-3", { notify() {} });
  expect(textsOf(body())).toContain("Decision for round 3");
  expect(textsOf(body())).not.toContain("Decision for round 2");
  history.push({ kind: "review", text: "Round 4: 2 open findings" });
  expect(textsOf(body()).join(" ")).toContain("4 → 2");
  history.push({ kind: "fix", text: "1 fixed, 1 rejected" });
  click(body(), "round-3-4", { notify() {} });
  expect(textsOf(body())).toContain("1 fixed, 1 rejected");
  expect(textsOf(body())).not.toContain("Decision for round 3");
  for (const n of [5, 6]) history.push({ kind: "review", text: `Round ${n}: 0 open findings` });
  expect(textsOf(body()).join(" ")).toContain("… 10 → 4 → 2 → 0 → 0");
  click(body(), "log-3", { notify() {} });
  expect(textsOf(body())).toContain("Decision for round 1");
});

it("renders the original Markdown only when the task brief is visible", async () => {
  const { TextView } = await import("gpui-base");
  const markdown = vi.spyOn(TextView, "markdown");
  const body = "Check **snapshots**.\n\n- `read-only-anomaly-2/1`\n- `git show rev:<path>`";
  try {
    d.set({ body }, 2);
    const { view } = open();
    const row = () => view.row(d.now(), d.task(2));
    row();
    expect(markdown).not.toHaveBeenCalled();
    view.opened.add(2);
    row();
    expect(markdown).toHaveBeenCalledWith(`task-body-${d.now().id}-2`, body);
    d.set({ history: [{ kind: "write", text: "Draft" }] }, 2);
    row();
    expect(markdown).toHaveBeenCalledTimes(1);
    view.opened.add("brief-2");
    row();
    expect(markdown).toHaveBeenCalledTimes(2);
  } finally {
    markdown.mockRestore();
  }
});
