#!/usr/bin/env node
// Reads a plan with the parser of the drove, so a plan that passes here runs as written.
import { readFileSync } from "node:fs";
import { parsePlan, uncovered } from "../../review/plan.js";

const file = process.argv[2];
if (!file) {
  console.error("Usage: check.mjs <plan.md>");
  process.exit(2);
}

let plan;
try {
  plan = parsePlan(readFileSync(file, "utf8"));
} catch (e) {
  console.error(`Not exact: ${e.message}`);
  process.exit(1);
}

if (!plan) {
  console.error('Not exact: the plan has no "## Tasks" section with "### 1. <title>" tasks. The drove splits it as free text.');
  process.exit(1);
}

const gaps = uncovered(plan);
for (const a of gaps) console.error(`No task covers ${a.id}: ${a.text}`);

for (const t of plan.tasks) {
  const deps = [t.after, ...t.waitsFor].filter(Boolean);
  console.log(`${t.n}. ${t.title} · ${t.effort}${deps.length ? ` · after ${deps.join(", ")}` : ""} · ${t.criteria.length} checks${t.meets.length ? ` · covers ${t.meets.join(", ")}` : ""}`);
}
console.log(`${plan.tasks.length} tasks, ${plan.acceptance.length} acceptance criteria.`);
process.exit(gaps.length > 0 ? 1 : 0);
