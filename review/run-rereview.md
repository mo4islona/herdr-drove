The author answered your review of pull request #{{pr}} (branch `{{branch}}`). The findings are in `{{previous}}`, and the author's answer is in `{{reply}}`: each finding is "fixed" or "rejected" with a reason. The branch is checked out here.

This is still a read-only review: do not edit, commit or push anything. Do not run the full test set. To check a finding, you can run single tests where the repo notes say tests run, in a folder of your own (`review-{{pr}}`) on a shared test machine.

1. For each previous finding, check the code now. Give it a status:
   - `fixed`: the code is correct now.
   - `accepted`: the author rejected it, and the reason is good.
   - `kept`: it is not fixed, or the author rejected it and the reason does not hold. Say why in one line.
2. Review the code that changed since your last review with the same rules. Give new findings the next free IDs.
3. Check the total complexity of the PR against its base branch again.

Write two files, in this order:

1. The result as Markdown to `{{file}}`.
2. This JSON to `{{json}}`, with every previous finding and every new one:
   `{"findings": [{"id": "F1", "severity": "...", "status": "fixed" | "accepted" | "kept" | "new", "title": "...", "where": "file:line"}]}`

Then reply only "Review written".
