import { beforeEach, expect, it } from "vitest";
import { host, resetHost, sentTo } from "herdr";
import { click, textsOf } from "gpui-kit";
import { Decision } from "../review/decision.js";
import { drove, finding } from "./fake/drove.js";

let d;
beforeEach(() => {
  resetHost();
  d = drove([{}]);
  d.set({
    state: "needs", step: "decide", pr: 89, branch: "b", round: 3, maxRounds: 3,
    decision: { blocking: ["F1"] },
    needs: { reason: "limit", summary: "The round limit came.", findings: ["F1"], report: "**Status:** F1 circles.\n\n| Round | Case |", note: "Use an allow list." },
  });
  d.write("r3.json", { findings: [finding("F1", "bug", "kept")] });
});

function open() {
  host.props = { id: d.now().id, n: 1 };
  const view = new Decision();
  view.init();
  let work;
  const cx = { notify() {}, spawn: (fn) => { work = fn(cx); } };
  return {
    texts: () => textsOf(view.render(cx)),
    click: async (id) => { click(view.render(cx), id, cx); await work; },
  };
}

it("shows the whole report and the note, with the note as the main choice", () => {
  const texts = open().texts();
  expect(texts).toContain("Task 1 · PR #89 · Task 1");
  expect(texts).toContain("**Status:** F1 circles.\n\n| Round | Case |");
  expect(texts).toContain("Use an allow list.");
  expect(texts.slice(texts.indexOf("Send with the note"))).toEqual(["Send with the note", "One more round", "Approve as is", "Skip", "Close"]);
});

it("sends the note to the author on Send with the note", async () => {
  await open().click("dc-steer");
  expect(d.task()).toMatchObject({ state: "active", step: "fix" });

  await d.tick();
  expect(sentTo("author").at(-1)).toContain("The person decided: Use an allow list.");
});

it("says so when the task no longer waits for the person", () => {
  d.set({ state: "active", needs: null });
  expect(open().texts()).toContain("This task does not wait for you now.");
});
