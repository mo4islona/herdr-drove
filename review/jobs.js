import { shared, setShared, spaces, panes, readTextFile, appHome, home, knownAgents, exec } from "herdr";

// /tmp, not the repo: the Codex workspace-write sandbox can write there, and the PR stays clean.
export const DIR = "/tmp/herdr-review";

const FAMILY = {
  "claude-code": "anthropic", claude: "anthropic",
  codex: "openai",
  gemini: "google", antigravity: "google",
  kimi: "moonshot",
};

export function familyOf(x) {
  return FAMILY[x?.app] ?? FAMILY[x?.program?.key] ?? FAMILY[x?.key] ?? null;
}

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

// The Claude CLI cannot list its models, so this list is fixed.
const CLAUDE_MODELS = [
  { id: "claude-fable-5-2", name: "Fable 5.2", efforts: EFFORTS },
  { id: "claude-opus-5-6", name: "Opus 5.6", efforts: EFFORTS },
  { id: "claude-opus-5-5", name: "Opus 5.5", efforts: EFFORTS },
  { id: "claude-sonnet-5-6", name: "Sonnet 5.6", efforts: EFFORTS },
  { id: "claude-sonnet-5-5", name: "Sonnet 5.5", efforts: EFFORTS },
  { id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: EFFORTS },
];

// Codex keeps the models of the account in a local cache; its config has the person's default.
async function codexModels() {
  const cache = JSON.parse((await readTextFile(`${home()}/.codex/models_cache.json`)) ?? "{}");
  const config = (await readTextFile(`${home()}/.codex/config.toml`)) ?? "";

  const models = (cache.models ?? [])
    .filter((m) => m.visibility === "list")
    .sort((a, b) => a.priority - b.priority)
    .map((m) => ({ id: m.slug, name: m.display_name, efforts: m.supported_reasoning_levels.map((l) => l.effort) }));

  // The review default is Astra, not the Codex default, while the account has it.
  const preferred = models.find((m) => m.id === "gpt-6.3-astra")?.id;

  return {
    models,
    model: preferred ?? config.match(/^model\s*=\s*"([^"]+)"/m)?.[1],
    effort: config.match(/^model_reasoning_effort\s*=\s*"([^"]+)"/m)?.[1],
  };
}

// Agents with a model choice. Other installed agents run with their own default model.
const TUNABLE = {
  claude: {
    load: async () => ({ models: CLAUDE_MODELS, model: "claude-opus-5-6", effort: "medium" }),
    argv: (run, model, effort) => [...run, "--model", model, "--effort", effort],
  },
  codex: {
    load: codexModels,
    argv: (run, model, effort) => [...run, "-m", model, "-c", `model_reasoning_effort=${effort}`],
  },
};

const AGENTS_CACHE = "new-menu.agents";

// Installed agents, the tunable ones first, each with its models when it has a choice.
export async function reviewers(machine) {
  let agents = shared(AGENTS_CACHE)?.[machine ?? ""] ?? [];
  try {
    agents = await knownAgents({ on: machine });
  } catch {}

  const installed = agents.filter((a) => a.installed);
  installed.sort((a, b) => Number(b.key in TUNABLE) - Number(a.key in TUNABLE));

  return Promise.all(installed.map(async (a) => {
    const tunable = TUNABLE[a.key];
    const extra = tunable ? await tunable.load().catch(() => ({ models: [] })) : { models: [] };
    return { ...a, family: familyOf(a), ...extra };
  }));
}

/** `wanted` if the model supports it, else "high", else the highest level. */
export function supportedEffort(efforts = [], wanted) {
  if (efforts.includes(wanted)) return wanted;
  return efforts.includes("high") ? "high" : efforts.at(-1);
}

export function reviewerArgv(agent, model, effort) {
  const tunable = TUNABLE[agent.key];
  return tunable && model ? tunable.argv(agent.run, model, effort) : agent.run;
}

// A reviewer from another model family sees what the author's family misses.
export function defaultReviewer(list, family) {
  return list.find((a) => a.family !== family && a.models.length > 0)
    ?? list.find((a) => a.family !== family)
    ?? list[0];
}

// The shown tab, and the agent in it that gets the review back.
export function currentSource() {
  const space = spaces().find((s) => s.active);
  const tab = space?.tabs.find((t) => t.active);
  if (!tab) return null;

  const inTab = panes().filter((p) => p.tab === tab.id && p.terminal);
  const agent = inTab.find((p) => p.focused && p.program?.agent) ?? inTab.find((p) => p.program?.agent);
  const pane = agent ?? inTab.find((p) => p.focused) ?? inTab[0];

  return {
    space: space.id,
    machine: space.machine,
    tab: tab.id,
    tabName: tab.named ? tab.name : `${space.name} / ${tab.name}`,
    terminal: agent?.terminal ?? null,
    program: agent?.program?.name ?? null,
    family: familyOf(agent),
    cwd: pane?.cwd ?? space.folder,
  };
}

// Open PRs of the repo at `cwd`, and the one of the checked-out branch, if any.
export async function pullRequests(cwd, machine) {
  const fields = "number,title,headRefName,author,isDraft";
  const [list, branch] = await Promise.all([
    exec("gh", ["pr", "list", "--limit", "100", "--json", fields], { cwd, on: machine }),
    exec("git", ["branch", "--show-current"], { cwd, on: machine }),
  ]);
  if (list.code !== 0) throw new Error(list.stderr.trim() || "gh pr list failed");

  const current = branch.stdout.trim();
  const prs = JSON.parse(list.stdout).map((p) => ({
    number: p.number,
    title: p.title,
    branch: p.headRefName,
    author: p.author?.login ?? "",
    draft: p.isDraft,
    current: p.headRefName === current,
  }));

  return { prs, branch: current };
}

// Placeholders for the templates: what to review, and how to read it.
// `author`: a new agent that applies the fixes, so it must check the PR branch out.
export function targetVars(pr, { author = false } = {}) {
  if (!pr) {
    return {
      target: "the current branch",
      access: "It has no PR: use the diff against the default branch (`git diff $(git merge-base HEAD origin/HEAD)`).",
    };
  }

  const target = `pull request #${pr.number} “${pr.title}” (branch \`${pr.branch}\`)`;
  if (pr.current) return { target, access: "Its branch is checked out here, so the working tree has its code." };

  const access = author
    ? `Its branch is not checked out. Check it out first with \`gh pr checkout ${pr.number}\`. If the working tree has uncommitted work, stop and ask.`
    : `Its branch is not checked out, and you must not check it out. Read it with \`gh pr view ${pr.number}\` and \`gh pr diff ${pr.number}\`. Read a file at the PR head with \`git fetch origin pull/${pr.number}/head\` and \`git show FETCH_HEAD:<path>\`.`;
  return { target, access };
}

const KEY = "review.jobs";

export const jobs = () => shared(KEY) ?? [];
export const saveJobs = (list) => setShared(KEY, list);
export const addJob = (job) => setShared(KEY, [...jobs(), { created: Date.now(), ...job }]);
export const updateJob = (id, patch) => setShared(KEY, jobs().map((j) => (j.id === id ? { ...j, ...patch } : j)));
export const dropJob = (id) => setShared(KEY, jobs().filter((j) => j.id !== id));

export async function template(name, vars) {
  const text = (await readTextFile(`${appHome()}/mods/review/${name}.md`)) ?? "";
  return text.replace(/\{\{(\w+)\}\}/g, (match, key) => vars[key] ?? match).trim();
}

