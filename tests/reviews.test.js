import { beforeEach, expect, it } from "vitest";
import { host, resetHost } from "herdr";
import { click, textsOf } from "gpui-kit";
import { Reviews } from "../review/reviews.js";
import { drove, finding } from "./fake/drove.js";

let d;
beforeEach(() => {
  resetHost();
  d = drove([{}]);
  d.set({ state: "active", step: "decide", pr: 133, round: 2 });
});

async function open(round = 2) {
  host.props = { id: d.now().id, n: 1, round };
  const view = new Reviews();
  const cx = { notify() {} };
  let loading;
  view.init({ spawn: (work) => { loading = work(cx); } });
  await loading;

  return {
    texts: () => textsOf(view.render()),
    click: (id) => click(view.render(), id, cx),
  };
}

it("shows one thread per finding, with the open ones first and the worst on top", async () => {
  d.write("r1.json", { findings: [finding("F1"), finding("F2", "nit"), { ...finding("F3"), impact: "low" }, { ...finding("F4"), impact: "high" }] });
  d.write("r2.json", { findings: [finding("F1", "bug", "fixed"), finding("F2", "nit", "kept"), { ...finding("F3", "bug", "kept"), impact: "low" }, { ...finding("F4", "bug", "kept"), impact: "high" }] });

  const view = await open();
  const ids = () => view.texts().filter((t) => /^F\d$/.test(t));
  expect(view.texts()[0]).toBe("Task 1 · PR #133");
  expect(ids()).toEqual(["F4", "F3", "F2", "F1"]);
  view.click("rv-filter-closed");
  expect(ids()).toEqual(["F1"]);
});

it("tells the story of a finding from the review, the answer and the next round", async () => {
  host.files.set(d.file("r1.md"), "# Review\n## F1 Two payouts\nBoth requests pay.\n## Other\nText\n\n| F2 | nit | Rename it |");
  d.write("r1.json", { findings: [finding("F1"), finding("F2", "nit")] });
  d.write("r1-reply.json", { findings: [{ id: "F1", action: "fixed", reason: "Added an index." }] });
  d.write("r2.json", { findings: [finding("F1", "bug", "fixed")] });

  const view = await open();
  view.click("th-F1");
  expect(view.texts()).toEqual(expect.arrayContaining([
    "Reviewer · round 1", "Both requests pay.", "Author · fixed", "Added an index.", "Reviewer · round 2 · fixed",
  ]));
  expect(view.texts()).not.toContain("Text");

  view.click("th-F2");
  expect(view.texts()).toEqual(expect.arrayContaining(["Rename it", "Not sent to the author: nit does not block a Standard task."]));
});

it("shows the person's decision and an approval with an open finding", async () => {
  d.set({ state: "approved", history: [{ kind: "you", text: "The author is right: F1", at: 1 }] });
  d.write("r1.json", { findings: [finding("F1")] });

  const view = await open(1);
  view.click("th-F1");
  expect(view.texts()).toEqual(expect.arrayContaining(["The author is right", "The task was approved with this finding open."]));
});

it("opens with a broken review file", async () => {
  host.files.set(d.file("r1.json"), "{");
  expect((await open(1)).texts()).toContain("No findings here.");
});
