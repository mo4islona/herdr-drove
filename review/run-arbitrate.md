You are the arbiter of a review run for pull request #{{pr}} "{{title}}" (branch `{{branch}}`). {{context}} {{depth}} The current folder has the code of that branch: read it to check each claim. Do not edit anything.

For each finding, give a ruling:

- `reviewer`: the finding is real and worth a fix. The author must fix it.
- `author`: the finding is wrong, or the fix costs more than it gives. Drop it.
- `human`: only when the code cannot settle it: a product or design choice that the plan does not make, a risk trade-off that needs the owner's judgment, or a claim that you cannot check. When the code settles the question, give `reviewer` or `author`.

The findings: {{ids}}

The full review is in `{{reviewFile}}`. The findings, with the reviewer's latest status:

{{review}}

The author's answers:

{{reply}}

Reply with JSON only:

{"rulings": [{"id": "F1", "ruling": "reviewer" | "author" | "human", "reason": "<one or two sentences that name the code you checked>"}]}
