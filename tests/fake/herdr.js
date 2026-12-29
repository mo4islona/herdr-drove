import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const APP_HOME = "/fake-home/.config/herdr-app";
const MOD = `${APP_HOME}/mods/review/`;
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });

/** The state of the fake host. A test changes it, then checks what the mod did. */
export let host;

export function resetHost() {
  host = {
    shared: {},
    files: new Map(),
    terminals: [],
    agents: [],
    panes: [],
    spaces: [],
    known: [],
    props: {},
    execs: [],
    commands: [],
    notices: [],
    // The orchestrator's answers, in order.
    answers: [],
    // Program name -> (args, options) => result. No result means the default one.
    programs: {},
    next: 1,
  };
}
resetHost();

/** Adds a live agent in its own pane. */
export function addAgent(address, { status = "idle", turn = 0, tab = "tab1", ...pane } = {}) {
  host.terminals.push({ address, state: "live", turn });
  host.agents.push({ address, status });
  host.panes.push({ pane: `pane-${address}`, terminal: address, tab, ...pane });
}

export function setAgent(address, { status, turn }) {
  if (status !== undefined) host.agents.find((a) => a.address === address).status = status;
  if (turn !== undefined) host.terminals.find((t) => t.address === address).turn = turn;
}

export function closeAgent(address) {
  host.terminals = host.terminals.filter((t) => t.address !== address);
  host.agents = host.agents.filter((a) => a.address !== address);
  host.panes = host.panes.filter((p) => p.terminal !== address);
}

/** The texts that `hc send` typed into a terminal. */
export const sentTo = (address) => host.execs
  .filter((e) => e.program === "hc" && e.args[0] === "send" && e.args[1] === address)
  .map((e) => e.args[2]);

export const execsOf = (program) => host.execs.filter((e) => e.program === program);

function herdrApp([, command, ...args]) {
  const option = (name) => args[args.indexOf(`--${name}`) + 1];
  const id = host.next++;

  if (command === "tab.new" && args.includes("--mod")) {
    host.panes.push({ pane: `panel${id}`, tab: `newtab${id}`, terminal: null, mod: option("mod") });
    return ok(JSON.stringify({ tab: `newtab${id}`, pane: `panel${id}` }));
  }

  if (command === "tab.new") {
    addAgent(`term${id}`, { tab: `newtab${id}` });
    return ok(JSON.stringify({ tab: `newtab${id}`, terminal: `term${id}` }));
  }

  const source = host.panes.find((p) => p.pane === option("pane"));
  if (args.includes("--mod")) return ok(JSON.stringify({ pane: `panel${id}` }));
  addAgent(`term${id}`, { tab: source.tab });
  return ok(JSON.stringify({ pane: `pane-term${id}`, terminal: `term${id}` }));
}

function claude() {
  if (host.answers.length === 0) throw new Error("The test gave no orchestrator answer");
  const answer = host.answers.shift();
  return ok(typeof answer === "string" ? answer : JSON.stringify(answer));
}

// The split runs `sh -c 'claude "$@" < /dev/null > "$0"' <log> <args>`: the answer goes to the log as `stream-json`.
async function sh(args, options) {
  if (args[0] !== "-c" || !args[1].includes("claude")) return ok();

  const [, , log, ...rest] = args;
  const result = await (host.programs.claude ?? claude)(rest, options);
  if (result.code === 0) {
    const events = [
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "/code/plan.md" } }] } },
      { type: "result", subtype: "success", is_error: false, result: result.stdout },
    ];
    host.files.set(log, events.map((e) => JSON.stringify(e)).join("\n"));
  }
  return { ...result, stdout: "" };
}

const DEFAULTS = { "herdr-app": herdrApp, claude, sh };

// --- The API of the real module -------------------------------------------------------------

export const shared = (key) => host.shared[key];
export const setShared = (key, value) => { host.shared[key] = value; };
export const terminals = () => host.terminals;
export const agents = () => host.agents;
export const panes = () => host.panes;
// Herdr refuses an address that is not a string.
export function terminalRows(address) {
  if (typeof address !== "string") throw new Error(`\`herdr.terminalRows\`: argument 1 must be a string, got ${address}`);
  return null;
}
export const spaces = () => host.spaces;
export const props = () => host.props;
export const home = () => "/fake-home";
export const appHome = () => APP_HOME;
export const knownAgents = async () => host.known;
export const notify = (notice) => { host.notices.push(notice); };
export const run = (name, args) => { host.commands.push({ name, args }); };
export const closeOverlay = () => {};
export const pickFiles = async () => [];
export const theme = () => ({});

// The templates come from the real mod folder, so a wrong placeholder fails a test.
export async function readTextFile(path) {
  if (path.startsWith(MOD)) return readFile(new URL(`../../review/${basename(path)}`, import.meta.url), "utf8");
  return host.files.get(path) ?? null;
}

export async function exec(program, args = [], options = {}) {
  host.execs.push({ program, args, options });
  const result = await (host.programs[program]?.(args, options) ?? DEFAULTS[program]?.(args, options));
  return result ?? ok();
}
