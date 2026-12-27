You write a report for the person who owns task {{n}} "{{title}}" of a review run: pull request #{{pr}}, branch `{{branch}}`. {{context}} The current folder has the code of that branch: read it to check the claims. Do not edit anything.

The findings: {{ids}}.

The review rounds are in these files, oldest first: {{files}}. Each `rN.md` is the reviewer's round N. Each `rN-reply.json` is the author's answer to round N. Read the history of each finding across all rounds, not only the last one.

For each finding, find out:

- what goes wrong, in plain words, for a user of the code;
- how the finding changed from round to round: the reviewer's case and the author's fix;
- the pattern: the fixes converge, the finding goes in circles (each fix closes one case and the reviewer finds a new case of the same fault), or the two models really disagree;
- who is right, and why. Name the code that you checked.

Then write the JSON fields:

- `pattern`: one sentence about the findings together.
- `note`: an instruction to the author for the next fix, when a different method can settle the findings. Tell the method, not one more case: for example, turn a list of blocked cases into a list of allowed cases. Five sentences at most. Leave it empty when no instruction helps.
- `report`: Markdown for the person, in the form below. The person reads it in a narrow panel and decides in one minute: keep each table cell short, put code in backticks, and leave out facts that do not help the decision.

```
**Status:** <one sentence: what blocks the task, and what you recommend.>

### F1 · <title>
<What goes wrong, in one or two sentences.>

| Round | Reviewer's case | Author's fix |
|---|---|---|
| 1 | <short> | <short> |

**Pattern:** <one sentence>

**My view:** <who is right, and why, in two sentences at most>

### Your choices
- **<choice>**: <what happens, in one sentence>
```

The person's choices: {{choices}}. Write one line for each choice. Write "Send with the note" only when `note` is not empty.

Use plain, short English: one fact in each sentence, the active voice, and no filler.

Reply with JSON only:

{"pattern": "...", "note": "...", "report": "..."}
