---
name: drove-plan
description: Write a plan for a Herdr drove in the exact format, with acceptance criteria and a numbered task list, so the drove runs the tasks as written and checks that the plan is done. Use when the user asks for a drove plan, a plan to run with Drove, or to turn a design, spec or free-text plan into drove tasks; also to check or fix a drove plan.
argument-hint: <what to build, or a path to a design or a free-text plan> [output path]
---

# Write a drove plan

A drove runs one PR for each task of a plan. It reads a plan in two ways:

- **Exact format** (this skill): the plan has a `## Tasks` section. The drove uses the tasks as written. No orchestrator rewrites them.
- **Free text**: any other plan. The orchestrator splits it, and the tasks can lose requirements.

Always write the exact format. A plan in the exact format with an error does not fall back to free text: the drove shows the error.

## What the drove does with the plan

- The author gets the task text and its `Done when:` list. It must show in the PR how each check holds.
- The reviewer gets the same text. A part of the task that the PR does not do, or does only with a stub, is a high bug.
- After the last merge, one task checks each acceptance criterion on the base branch. A criterion that does not hold stops the drove and asks the person. The person can add a task for the gaps.

So the plan gets done only when its checks are concrete. A vague check passes with vague work.

## The format

````markdown
# <Title of the drove>

## Goal

<One to three sentences: what the user or system can do after the plan, that it cannot do now.>

## Acceptance criteria

- [A1] <A fact on the base branch that a command, test or file shows.>
- [A2] ...

## Tasks

### 1. <Imperative title, one change>

Effort: quick | standard | deep
After: none | <one earlier task number>
Waits for: none | <earlier task numbers, comma separated>
Covers: <acceptance IDs, comma separated> | none

<What to change: the files, modules, interfaces and the behavior. Constraints. What not to do.>

Done when:
- <A check that a reviewer can see in the diff, a test or a command result.>
- ...

### 2. ...
````

Rules of the parser (`review/plan.js`):

- The field lines come directly after the task heading. `Effort:` is required. The others are optional.
- Number the tasks 1, 2, 3 in order. `After:` and `Waits for:` name only earlier tasks.
- `After:` is the one task whose branch becomes the base of this task. Use `none` when the task can start from the base branch: each `none` lets the task run in parallel.
- `Waits for:` holds the other tasks whose code this task needs. The task starts after they merge.
- Each task needs a `Done when:` list with at least one item.
- Each acceptance criterion has a unique ID in brackets. `Covers:` names only these IDs.

## How to write it

1. **Read first.** Read the code, the repo notes (`AGENTS.md`, `CLAUDE.md`, `CLAUDE.local.md`) and the design. Use real paths, names and commands, not guesses.
2. **Write the acceptance criteria before the tasks.** Each criterion is a result, not an activity: "`npm test` passes and `test/payouts.test.ts` has a test for a failed payout", not "payouts are tested". Each criterion names how to check it.
3. **Split into tasks.** One task is one concern and one reviewable PR, about 50 to 600 changed lines. Each task leaves the base branch green.
4. **Make each task do work.** A task that only writes a document, a plan, a design or a report does not make code exist. Use one only when a later task needs its decision, and then put the decision in `Done when:`.
5. **Write the checks.** Each `Done when:` item is one observable fact:
   - a test that exists and passes, with its name or file;
   - a command and its expected result;
   - a behavior at an interface: an endpoint, a CLI output, a row in a table.
   Do not write checks that a stub, a TODO, a skipped test, a mock of the thing under test, or a placeholder can meet. Do not write "works", "is correct", "is clean", "is documented" or "is investigated".
6. **Keep the requirements whole.** When the design says "all", "each" or a number, the check says it too. Do not soften it in the task.
7. **Cover each criterion.** Each acceptance criterion has at least one task with its ID in `Covers:`.
8. **Order for parallel work.** Keep `After: none` where you can. Put shared foundations (types, schema, interfaces) first.
9. **Set the effort.**
   - `quick`: config, docs, a rename, a small low-risk change.
   - `standard`: normal feature or fix work.
   - `deep`: concurrency, storage, money, security, data loss, or code that many callers use.
10. **Leave out the drove's own work.** Do not add tasks for the full test set, a review, the merge or the clean-up of the test machine: the drove does them.

## Check the plan

Run `check.mjs` from the folder of this skill. It uses the same parser as the drove:

```sh
node <folder of this skill>/check.mjs <plan.md>
```

It prints the tasks, or the first error. It also fails when an acceptance criterion has no task in `Covers:`. Fix each error and run it again until it passes.

Then read the plan once more as the reviewer of the last task:

- Can the plan be "done" while the goal is not met? Then a criterion is missing.
- Can a task pass its checks with a stub? Then make the check stronger.
- Does a task need code from a task that is not in its `After:` or `Waits for:`? Then add the dependency.

## Output

Write the plan to the path the user gives, else to `docs/plans/<slug>.md` in the repo. Do not commit it unless the user asks. Report the path, the number of tasks and criteria, and the checker result.

## Change a free-text plan

When the user gives a plan in free text, keep each requirement, number and constraint of it. Put each "done" statement into an acceptance criterion or a `Done when:` item. When the text leaves a result open, ask the user, or write the open item as a question at the end of your reply: do not invent a result.
