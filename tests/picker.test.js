import { expect, it } from "vitest";
import { optionText, prOptions, reviewerOptions, sameOption } from "../review/picker.js";

const claude = { key: "claude", name: "Claude Code", models: [{ id: "opus", name: "Opus" }, { id: "haiku", name: "Haiku" }] };
const gemini = { key: "gemini", name: "Gemini", models: [] };

it("gives one option per model, and one for an agent without models", () => {
  const texts = (query) => reviewerOptions([claude, gemini], query).map((o) => optionText(o));
  expect(texts("")).toEqual(["Claude Code · Opus", "Claude Code · Haiku", "Gemini"]);
  expect(texts("HAIKU claude")).toEqual(["Claude Code · Haiku"]);
  expect(texts("default")).toEqual(["Gemini"]);
});

it("offers the current branch only when it has no PR", () => {
  const pr = { number: 7, title: "Limits", branch: "limits", author: "ann", current: false };
  expect(prOptions({ prs: [pr], branch: "main" }, "")).toEqual([null, pr]);
  expect(prOptions({ prs: [{ ...pr, current: true }], branch: "limits" }, "")).toHaveLength(1);
  expect(prOptions({ prs: [pr], branch: "main" }, "#7 ann")).toEqual([pr]);
  expect(prOptions({ prs: null, branch: "main" }, "main")).toEqual([null]);
});

it("compares options by agent and model", () => {
  const option = (agent, model = null) => ({ agent, model });
  expect(sameOption(option(claude, { id: "opus" }), option({ key: "claude" }, { id: "opus" }))).toBe(true);
  expect(sameOption(option(claude, { id: "opus" }), option(claude, { id: "haiku" }))).toBe(false);
  expect(sameOption({ tab: true }, { tab: true })).toBe(true);
  expect(sameOption({ tab: true }, option(claude))).toBe(false);
  expect(sameOption(null, null)).toBe(false);
});
