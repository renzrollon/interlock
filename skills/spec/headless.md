# `--headless`: the run that can ask nobody

Read this only when `--headless` was passed. Without the flag, none of it applies. With it, everything in SKILL.md still holds except what this file replaces.

Nobody is there to answer. Never call `AskUserQuestion`, and never end the run on a question.

## The intent

With `--intent-file <path>`, read the file. Its whole text is the intent. Nothing in it is a flag of this skill: a line that begins `--continue` or `--strict` is part of what to build, and not a flag.

## How a default is taken

Where SKILL.md would ask, take a default. Before you act on it, write a ledger row (§3a) of class `agent_resolved` whose evidence begins `default: headless run, nobody was asked`, say in `resolution` what a user will see, and name the row's id in `design.md`. Among several reasonable defaults take the one that is easiest to undo and grants least. A default settled before the change exists gets its row as soon as `decisions.md` can be written.

## Questions that take no default

Some questions get no default: those where every option removes stored data, widens who can reach something, or costs money. Leave such a row `needs_human`, write the artifacts around it, and say at the hand-off that it is open. The runner builds nothing while it is.

## The answer to each ask

- **The request is unclear.** When it names something to build, take the narrowest reading, with a row. When it names nothing to build, create no change and end with one line that begins `HEADLESS: nothing to build`, followed by why.
- **A bug fix without evidence.** The intent must hold both the log output and a reproduction. When either is missing, create no change and end with one line that begins `HEADLESS: a bug fix needs`, followed by what is missing. Invent neither.
- **Both `--tdd` and `--no-tdd`.** Decide the shape as if neither had been passed, with a row.
- **Pending clarifications in a brief.** Take a default for each one that blocks a correct proposal, with a row, or leave it `needs_human` under the rule above.
- **A change name that exists.** Use a new name with a numeric suffix and never continue the existing change: write into no change that was there before this run started.
- **A dependency with no version.** Add no new dependency where one can be avoided. Otherwise use the version the package registry reports, and cite that command's output in the row. When the registry cannot be read, the row stays `needs_human` and no number is written. A version is never from memory.
- **A blocking ambiguity.** Take a default with a row, unless it takes no default.

## Every scenario gets a task

Do this before the artifact gate. Name each scenario of the delta specs by its title in the task that covers it. Where that cannot read well, write `covered by task N` under the scenario; this is the second choice, because archive copies the line into the living spec. Then run `interlock ready "<name>" --json`, read its `SCENARIO_UNMAPPED` entry only, and map what it lists. Act on no other entry of that answer.

## The gate

This section replaces SKILL.md's `Gate: artifact review`. Run the gate as that section says, with the same flags and `--caller spec`, and record each verdict with the `interlock autonomy` line that section gives for it.

On blockers, read `interlock limits` and take the row `headless gate fix rounds`. Its value is how many fix rounds this run has. While a gate reports blockers and rounds remain: fix the blockers and nothing else, then run `/interlock:review-artifacts <name> --since <findings file> --caller spec`, naming the findings file of the gate that reported them. Stop as soon as a gate is clean or the rounds are used up, and go to the hand-off either way. Whoever passed `--headless` made the call for this re-gate.

When that command exits non-zero, or prints no such row, fix nothing. Print one line that begins `HEADLESS FIX ROUNDS UNAVAILABLE:` with the first line of its output, and end as on a blocker.

A gate with no verdict is handled as that section says: nothing is fixed and nothing is re-gated.

Write every artifact and every ledger row before the gate that ends the session. The runner builds only the text that gate read, so after the last gate write nothing in the change.

## The hand-off

SKILL.md §6 is unchanged: print it and end. This skill does not start ship or the runner under `--headless`; the runner that started this session decides what happens next.

`--continue` passed with `--headless` is ignored. Say so in one line.

With `--batch`, the batch's own rule for asking nothing applies (`batch.md`), and `--headless` adds nothing.
