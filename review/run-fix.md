The reviewer reviewed pull request #{{pr}} (branch `{{branch}}`). The review is in `{{review}}`.

{{place}}

Keep command output short, because each later turn reads it again: send long build and test output to a log file, and show only the summary and the failures. Wait for a long run with one blocking command, not with repeated checks.

Answer these findings: {{ids}}. {{note}}

{{optional}}

- Fix each finding that is real.
- Reject a finding only when it is wrong. Give a reason that the reviewer can check in the code.
- Do not change code that no finding asks for.
- {{tests}} Other tasks of this run use the same machines at the same time: on a shared test machine, copy the repo to a folder of your own, `{{folder}}` in the test folder, and not to the shared copy.

Commit and push to the PR branch. Then write this JSON to `{{reply}}`:
`{"findings": [{"id": "F1", "action": "fixed" | "rejected", "reason": "..."}]}`

Then reply only "Fixes done".
