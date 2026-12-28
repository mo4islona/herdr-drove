import { beforeEach, describe, expect, it } from "vitest";
import { addAgent, closeAgent, host, resetHost, setAgent } from "herdr";
import { migrate, pending, phase, tabOf, turnAfterSend } from "../review/state.js";

const job = (patch = {}) => ({
  terminal: "reviewer", source: { terminal: "author" }, task: null, handback: null, reviewTurn: 0, handedTurn: null, ...patch,
});

beforeEach(() => {
  resetHost();
  addAgent("reviewer");
  addAgent("author");
});

describe("phase", () => {
  it("is gone when the reviewer closed, also with a written review", () => {
    closeAgent("reviewer");
    expect(phase(job(), true)).toBe("gone");
  });

  it("is starting while the prompt waits", () => {
    expect(phase(job({ task: "Review this" }), false)).toBe("starting");
  });

  it.each([
    ["working", 0, true, "reviewing"],
    ["idle", 1, true, "ready"],
    ["blocked", 0, false, "blocked"],
    ["idle", 0, false, "reviewing"],
    ["idle", 1, false, "stalled"],
  ])("with a reviewer that is %s at turn %i, written=%s, is %s", (status, turn, written, expected) => {
    setAgent("reviewer", { status, turn });
    expect(phase(job(), written)).toBe(expected);
  });

  it("follows the author after the handback", () => {
    const handed = job({ handedTurn: 2 });
    setAgent("author", { status: "working", turn: 2 });
    expect(phase(handed, true)).toBe("fixing");
    setAgent("author", { status: "idle", turn: 3 });
    expect(phase(handed, true)).toBe("fixed");
  });

  it("is fixed when the author closed after the handback", () => {
    closeAgent("author");
    expect(phase(job({ handedTurn: 0 }), true)).toBe("fixed");
  });
});

it("counts the current turn as finished when text goes to a working agent", () => {
  setAgent("author", { status: "idle", turn: 4 });
  expect(turnAfterSend("author")).toBe(4);
  setAgent("author", { status: "working" });
  expect(turnAfterSend("author")).toBe(5);
});

it("prefers the tab where the pane is now", () => {
  host.panes[0].tab = "moved";
  expect(tabOf("reviewer", "saved")).toBe("moved");
  expect(tabOf("missing", "saved")).toBe("saved");
});

it("gives the text that waits for an agent", () => {
  expect(pending(job({ task: "text", created: 7 }))).toMatchObject({ field: "task", terminal: "reviewer", since: 7 });
  expect(pending(job({ handback: "text", handedAt: 9 }))).toMatchObject({ field: "handback", terminal: "author", since: 9 });
  expect(pending(job())).toBeNull();
});

describe("migrate", () => {
  const old = { id: "a", terminal: "reviewer", source: { terminal: "author" } };

  it("leaves a current job alone", () => {
    expect(migrate(job())).toBeNull();
  });

  it("maps the old states to turns", () => {
    setAgent("author", { turn: 3 });
    expect(migrate({ ...old, state: "ready" }).handedTurn).toBeNull();
    expect(migrate({ ...old, state: "fixing" }).handedTurn).toBe(3);
    expect(migrate({ ...old, state: "fixed" }).handedTurn).toBe(-1);
    expect(migrate({ ...old, handedBack: true, authorWorked: true })).toEqual({ ...old, task: null, reviewTurn: 0, handedTurn: -1 });
  });
});

it("gives the saved tab for an agent with no terminal, not the tab of a mod pane", () => {
  host.panes.push({ pane: "panel1", tab: "modtab", terminal: null, mod: "review" });
  expect(tabOf(null, "saved")).toBe("saved");
});
