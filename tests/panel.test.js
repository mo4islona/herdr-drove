import { beforeEach, expect, it } from "vitest";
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
