Task {{n}} of a review run: **check that the plan is done**. All other tasks of the run merged into `{{base}}`.

{{place}}

Keep command output short, because each later turn reads it again: send long build and test output to a log file, and show only the summary and the failures. Wait for a long run with one blocking command, not with repeated checks.

The goal of the plan:

{{goal}}

The acceptance criteria of the plan:

{{criteria}}

1. Run `git fetch`, then `git checkout --detach {{from}}`. Do not change code, commit or push.
2. Check each criterion on this code. Run the commands, tests and checks that show it, the way the repo's notes say (`AGENTS.md`, `CLAUDE.local.md`). When a check needs the test server, use the folder of this slot, `{{folder}}`. {{cores}}
3. A criterion holds only when you saw it hold. A stub, a TODO, a skipped test, a placeholder or a document that only describes the work does not make it hold. When you cannot check a criterion, it does not hold: say why.
4. Write this JSON to `{{file}}`:
   `{"criteria": [{"id": "A1", "met": true | false, "evidence": "<one line: what you ran or read, and what you saw>"}]}`
   Give every criterion of the list, in its order.

Then reply only "Check done".
