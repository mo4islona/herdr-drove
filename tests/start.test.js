import { beforeEach, describe, expect, it } from "vitest";
import { addAgent, execsOf, host, resetHost, sentTo, setAgent } from "herdr";
import { addJob, jobs } from "../review/jobs.js";
import { openAuthor, openReviewer, reReview, sendText } from "../review/start.js";

const FILE = "/tmp/herdr-review/a-r1.md";
const failed = (error) => ({ code: 1, stdout: "", stderr: typeof error === "string" ? error : JSON.stringify({ error }) });

beforeEach(resetHost);

describe("sendText", () => {
  it("sends once when hc accepts the text", async () => {
    await sendText("author", "text", FILE);
    expect(sentTo("author")).toEqual(["text"]);
  });

  it("tries again only when hc typed nothing", async () => {
    let tries = 0;
    host.programs.hc = () => (++tries < 3 ? failed({ kind: "unavailable", message: "not ready" }) : undefined);
    await sendText("author", "text", FILE);
    expect(sentTo("author")).toHaveLength(3);
  });

  it("accepts a failed send when the screen shows the text, also when it is wrapped", async () => {
    host.programs.hc = ([command]) => (command === "send"
      ? failed("timeout")
      : { code: 0, stdout: "Read /tmp/herdr-re\n  view/a-r1.md", stderr: "" });
    await sendText("author", "text", FILE);
    expect(sentTo("author")).toHaveLength(1);
  });

  it("fails when the text is not on the screen", async () => {
    host.programs.hc = ([command]) => (command === "send" ? failed({ kind: "busy", message: "The agent is busy" }) : undefined);
    await expect(sendText("author", "text", FILE)).rejects.toThrow("The agent is busy. Check the agent pane");
  });
});

describe("openReviewer", () => {
  const source = { terminal: "author", tab: "tab1", space: "s1", cwd: "/code" };

  it("splits the author pane and gives the focus back in the shown tab", async () => {
    addAgent("author");
    host.spaces = [{ active: true, tabs: [{ id: "tab1", active: true }] }];
    const out = await openReviewer(source, "Review", ["codex"], "prompt");
    expect(out).toMatchObject({ tab: "tab1", task: "prompt" });
    expect(host.commands).toContainEqual({ name: "pane.focus", args: { pane: "pane-author" } });
  });

  it("leaves the focus alone when the person looks at another tab", async () => {
    addAgent("author");
    host.spaces = [{ active: true, tabs: [{ id: "tab2", active: true }] }];
    await openReviewer(source, "Review", ["codex"], "prompt");
    expect(host.commands.map((c) => c.name)).not.toContain("pane.focus");
  });

  it("opens a tab that takes the prompt at once when the source tab closed", async () => {
    const out = await openReviewer(source, "Review", ["codex"], "prompt");
    expect(out.task).toBeNull();
    expect(execsOf("herdr-app")[0].args).toEqual(expect.arrayContaining(["tab.new", "--task", "prompt"]));
  });
});

it("opens a new author under the source pane, not under the reviewer", async () => {
  addAgent("reviewer", { focused: true });
  addAgent("shell");
  const out = await openAuthor({ terminal: "reviewer", tab: "tab1", source: { tabName: "aurora" } }, "Fix", ["claude"], "review text");
  expect(out).toMatchObject({ tab: "tab1", tabName: "aurora", handback: "review text" });
  expect(execsOf("herdr-app")[0].args).toEqual(expect.arrayContaining(["--pane", "pane-shell", "--direction", "down"]));
});

describe("reReview", () => {
  const job = { id: "a", round: 1, file: FILE, terminal: "reviewer", reviewTurn: 0, handedTurn: 2, notified: "fixed", pr: null };

  beforeEach(() => {
    addAgent("reviewer");
    setAgent("reviewer", { turn: 1 });
    addJob(job);
  });

  it("starts the next round with the same reviewer", async () => {
    await reReview(job);
    expect(jobs()[0]).toMatchObject({ round: 2, file: "/tmp/herdr-review/a-r2.md", reviewTurn: 1, handedTurn: null, notified: null });
    expect(sentTo("reviewer")[0]).toContain(FILE);
  });

  it("restores the job when the send fails", async () => {
    host.programs.hc = ([command]) => (command === "send" ? failed("closed") : undefined);
    await expect(reReview(job)).rejects.toThrow("closed");
    expect(jobs()[0]).toMatchObject(job);
  });
});
