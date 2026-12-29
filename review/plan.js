// The exact plan format. A plan in this format becomes its tasks as written: no orchestrator rewrites them.
// The drove-plan skill describes the format for the person who writes the plan.

const EFFORTS = ["quick", "standard", "deep"];

const TASKS_HEADING = /^##\s+Tasks\s*$/m;
const TASK_HEADING = /^###\s+(\d+)\.\s+(.+?)\s*$/;
const CRITERION = /^\s*[-*]\s+(?:\[([A-Za-z]?\d+)\]\s*|([A-Za-z]?\d+):\s+)?(.+?)\s*$/;
const FIELD = /^(Effort|After|Waits for|Covers):\s*(.*?)\s*$/i;
const DONE_WHEN = /^Done when:\s*$/i;

/** A level-2 section of the plan, without its heading, or null. */
function section(text, name) {
  const lines = text.split("\n");
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${name}\\s*$`, "i").test(l));
  if (start < 0) return null;

  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^##\s/.test(l));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
}

function bullets(text) {
  return text.split("\n").map((l) => l.match(CRITERION)).filter(Boolean);
}

function numbers(value, field, n) {
  if (/^(none|-|)$/i.test(value)) return [];

  const list = value.split(/[,\s]+/).filter(Boolean).map((v) => Number(v.replace(/^#/, "")));
  const wrong = list.find((k) => !Number.isInteger(k) || k < 1 || k >= n);
  if (wrong !== undefined) throw new Error(`Task ${n}: "${field}: ${value}" must name earlier tasks by number.`);
  return list;
}

function parseTask(n, title, lines) {
  const fields = {};
  let i = 0;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() && Object.keys(fields).length === 0) continue;
    const field = line.match(FIELD);
    if (!field) break;
    fields[field[1].toLowerCase()] = field[2];
  }

  const effort = (fields.effort ?? "").toLowerCase();
  if (!EFFORTS.includes(effort)) throw new Error(`Task ${n}: "Effort:" must be one of ${EFFORTS.join(", ")}.`);

  const after = numbers(fields.after ?? "none", "After", n);
  if (after.length > 1) throw new Error(`Task ${n}: "After:" names one task. Put the others in "Waits for:".`);
  const waitsFor = numbers(fields["waits for"] ?? "none", "Waits for", n).filter((k) => k !== after[0]);

  const rest = lines.slice(i);
  const done = rest.findIndex((l) => DONE_WHEN.test(l));
  if (done < 0) throw new Error(`Task ${n}: it has no "Done when:" list.`);

  const criteria = bullets(rest.slice(done + 1).join("\n")).map((m) => m[3]);
  if (criteria.length === 0) throw new Error(`Task ${n}: its "Done when:" list is empty.`);

  return {
    n,
    title,
    body: rest.slice(0, done).join("\n").trim(),
    effort,
    after: after[0] ?? null,
    waitsFor,
    criteria,
    // The plan's acceptance criteria that this task helps to meet. The name `covers` is for checkpoint tasks.
    meets: (fields.covers ?? "").split(/[,\s]+/).filter((id) => id && !/^none$/i.test(id)),
  };
}

/**
 * The tasks of a plan in the exact format, or null for a plan in free text.
 * A plan that has a "## Tasks" section is meant to be exact, so an error in it throws.
 */
export function parsePlan(text) {
  if (!TASKS_HEADING.test(text ?? "")) return null;

  const tasksText = section(text, "Tasks");
  const lines = tasksText.split("\n");
  const starts = lines.map((l, i) => (TASK_HEADING.test(l) ? i : -1)).filter((i) => i >= 0);
  if (starts.length === 0) return null;

  const tasks = starts.map((start, k) => {
    const [, number, title] = lines[start].match(TASK_HEADING);
    const n = Number(number);
    if (n !== k + 1) throw new Error(`The task after task ${k} has the number ${n}. Number the tasks 1, 2, 3 in order.`);
    return parseTask(n, title, lines.slice(start + 1, starts[k + 1] ?? lines.length));
  });

  const acceptanceText = section(text, "Acceptance criteria");
  const acceptance = bullets(acceptanceText ?? "").map((m, i) => ({ id: m[1] ?? m[2] ?? `A${i + 1}`, text: m[3] }));
  if (acceptance.length === 0) throw new Error('The plan has no "## Acceptance criteria" list.');

  const ids = acceptance.map((a) => a.id);
  const twice = ids.find((id, i) => ids.indexOf(id) !== i);
  if (twice) throw new Error(`The acceptance criterion ${twice} is in the list two times.`);

  const unknown = tasks.flatMap((t) => t.meets.filter((id) => !ids.includes(id)).map((id) => `task ${t.n} covers ${id}`));
  if (unknown.length > 0) throw new Error(`No acceptance criterion has this ID: ${unknown.join(", ")}.`);

  return { goal: section(text, "Goal") ?? "", acceptance, tasks };
}

/** The acceptance criteria that no task covers. The drove still runs them, but no task may make them hold. */
export function uncovered(plan) {
  const met = new Set(plan.tasks.flatMap((t) => t.meets));
  return plan.acceptance.filter((a) => !met.has(a.id));
}
