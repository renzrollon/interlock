# Design

## Context

See `proposal.md` for the why. This is E5 of `briefs/settle-tester-proof-epic.md` (its §4.8 and §5).

Line numbers below are of `origin/main` at `fce1ba7`, read on 2026-12-30. The local `main` this was written in is two commits ahead of origin and five behind it, and its settle skill is the pre-PR copy.

| Fact | Where |
|---|---|
| Ship prints `GOAL MET: interlock ship returned a terminal summary.` from its driver, on a halt too | `workflows/ship.js:831`, `docs/04-when-it-stops.md:291-298` |
| Spec prints `GOAL MET: interlock spec stopped at the checkpoint.` as the last line of its closing message | `skills/spec/SKILL.md:378` |
| Settle prints no such line | `skills/settle/SKILL.md`, no match for `GOAL MET` |
| Settle cannot be started by the model | `skills/settle/SKILL.md:7`, `disable-model-invocation: true` |
| Four kinds of step end the skill before its closing section | `:68` no pull request and no `--create`; `:123` a push that fails under `--create`; `:460` the `unknown flag` stop of the final verification; `:501` every `ANSWER NOT STARTED:` stop, the flag table's two (`:35-38`) included |
| A step that stops the **loop** early does not end the skill: the pass goes on to the assessment | `:166` |
| Three steps ask the person a question | `:55` which platform; `:70`, `:78` which change; `:758` overwriting a hand-written description |
| One step can end a turn in the middle of a pass | `:480-486`, on GitHub the checks wait runs with `run_in_background`; `:488-491`, on GitLab it is a poll with no background command |
| A stopped answer pass runs `interlock drift --changed "" --json` "and nothing else of this section", and the settle meter ends its run there | `:501`, `:855-861` |
| The command inventory check reads `interlock <word>` anywhere inside a fenced block of a skill as a CLI call, and in an inline span only at the span's start | `test/spine/cli-inventory.test.mjs:82-105` |

What Claude Code's goal page says (`code.claude.com/docs/en/goal`, read 2026-12-30), in its own words:

- "After each turn, a model checks whether the condition holds. If the model judges it not yet met, Claude starts another turn". The unmet verdict's reason is taken "as guidance for the next turn".
- "It doesn't run commands or read files independently".
- "If a subagent or a background shell command is still running when a turn ends, Claude Code skips the evaluation for that turn." A check-in can come due during a long wait; it asks Claude to "keep waiting if they're progressing".
- "If Claude answers the evaluator several turns in a row without using a tool, Claude Code stops the loop and returns control to you with the goal still set."
- "Setting a goal starts a turn immediately, with the condition itself as the directive."

## Goals / Non-Goals

**Goals:**

- A settle pass ends with one fixed line a `/goal` condition can quote, on every way a pass ends.
- A goal set on a settle pass cannot make the session answer a question for the person, repeat a step or claim the pull request can merge.
- Every new instruction is pinned by token, so a reword that drops one fails the suite.

**Non-Goals:**

- No CLI verb, flag, record, exit code, hook or meter change.
- No `--tester`, no proof comment, no `verify.proof` signal (E1 to E4).
- No goal line for a pass that is cut short by the person, a crash or a refused tool call: it prints nothing, and the goal stays set (D19).
- No change to what ends the settle meter's run.

## Decisions

Ids continue the brief's ledger. D11 is carried from it; D1 to D10 belong to E1 to E4 and stay in the brief.

### D12. The line is fixed: `GOAL MET: interlock settle ended its pass.`

The brief's §4.8 drew a line with a note URL and a head in it. That line belongs to `--tester`. Here the line carries no value of the pass, as ship's and spec's carry none: a test can pin it whole, a condition can quote its opening, and there is no URL for the model to mistype. A later change that wants to name a proof comment prints its own line above this one.

"Ended" is the word because it is true of a pass that ran to its close and of one that stopped at its first step. "Finished" would read as success.

*Alternative:* a line per outcome (`…posted a verdict`, `…stopped`). Rejected: a condition would have to list them, and the outcome is already in the lines above.

### D13. Every way a pass ends prints it, one time

The four kinds of step that end the skill each say the goal line follows, in the sentence that stops. The closing section ends with it. A loop that stops early does **not** print it at that stop, because the pass goes on; the `**Stopping early.**` paragraph stays without it, and a test pins that absence so the line cannot be printed twice.

Ship does the same: "Leftovers and a halt still print the ship line" (`docs/04-when-it-stops.md:298`).

### D14. The block sits above the flag table, not in a last section

`skills/spec/SKILL.md:22` records that after a compaction "Claude Code keeps only the start of a skill it loaded". A `--review` pass runs a review, fix rounds and a confirmation, so it is the pass most likely to be compacted, and a rule in a last section is the first thing lost. The block goes after the paragraph that begins `**This skill never merges` (`:21`) and before the flag table (`:23`).

The pointers at the stop sites and at the end of the closing section are a second chance, not the rule: each says `the goal line`, and the block says what that is.

*Alternative:* a `## 12.` section. Rejected for the reason above. It would also sit after the paragraph that tells a stopped answer pass to run "nothing else of this section", which invites the reading that nothing follows at all.

### D15. The stopped answer pass: the drift line stays the last command

The pending requirement "A stop before the fix round SHALL end the skill" says that pass runs a drift line "as its last step". Two readings:

- **Nothing may follow.** Then a stopped answer pass prints no goal line. Worked through: a person sets a goal, runs `/interlock:settle --answer` with no comment named, the skill lists the comments and stops. The goal is unmet, another turn starts, and it has nothing it can do.
- **It is the last command.** The meter ends its run at that line, which is why it is last. A printed line runs nothing. Worked through: the same pass prints `ANSWER NOT STARTED: no comment was named`, runs the drift line, prints the goal line, and the goal clears.

The second is taken. The requirement text of this change says the drift line "SHALL stay the last command that pass runs", so the base requirement is not modified. The closing section's paragraph for a stopped answer pass is not edited, and its tokens `in place of` and `nothing else of this section` stay pinned.

The base requirement's words "as its last step" will read against this one once both are living. The follow-up is under Open Questions.

### D16. A question prints no line, and a new turn repeats it

The pass has not ended while it waits for an answer. Printing the line there would clear the goal on a pass that then goes on. Not printing it means the evaluator finds the goal unmet and starts another turn with its reason as guidance. That turn is the risk: it is where a platform, a change, or the overwrite of a hand-written description could get picked for the person. So the block says: repeat the question, run no command, choose no answer. A turn that uses no tool is also what makes Claude Code hand control back.

The rule is keyed on who started the turn: "a turn the person did not start". The model can tell, because an evaluation arrives as feedback and not as the person's message. Keyed on "no answer yet", it would also catch the person's own reply, such as "show me the hand-written part first", and answer it with the same question. A message from the person is answered as usual, and the question stays open.

Each repeat turn before the hand-back reads the whole transcript again, and for the description question (§9a) that is the end of a long pass. `docs/04` says so without a number, so the person knows to answer or to clear the goal.

### D17. The checks wait prints no line, and needs no other rule in the skill

On GitHub the wait runs as a background command, so the evaluation is skipped until a turn ends without it. A check-in during a long wait asks Claude to keep waiting if the work is progressing. On GitLab the wait is a poll, so a turn that ends between two polls is evaluated, found unmet, and followed by a turn that goes on polling. The block says the same in one clause, so a check-in turn runs no step again. `docs/04` explains the mechanism and names the platform for each half; the skill only states the behaviour, which is the same on both.

### D18. An inline span, never a fence

Inside a fence the inventory check would read `interlock settle ended its pass.` as an unknown `settle` subcommand. The spec skill already carries its line as an inline span for this reason. The scenario "the line sits in no fenced block" pins it, and the inventory suite is in the Verify.

`docs/` is not read by that check, so `docs/04` keeps its fenced block of lines.

### D19. A pass that is cut short prints nothing

A pass cut short by the person, a crash or a refused tool call has not ended. After an interrupt or a crash the model is not running, so no rule could have it print a line. After a refused call it is running, and two cases differ:

- **The step names its own failure.** The refusal follows that step's rule. A refused `git push` under `--create` is a push that fails: the skill stops and the goal line follows.
- **It does not.** The model says what was refused and prints no goal line. "Start no step again" holds, so the turns a goal starts use no tool, and Claude Code hands control back with the goal still set.

`docs/04` says a pass that was cut short prints no line. The block says the second case too: the review of pull request #69 found that "Every pass ends with" the line, read alone, lets the model print it after a refusal and clear the goal on a pass that did not finish.

### D20. The requirements go in `review/merge-request-delivery`

`review/settle-loop` is the `--review` loop; the line belongs to every pass. `review/merge-request-delivery` already holds the skill-wide rules: `--create`, the labels, the name. Its Purpose still calls the skill `mr`; that is older than this change and is left alone.

### D21. The goal is typed first, and the condition holds its first turn still

The condition:

```text
/goal The transcript contains "GOAL MET: interlock settle", printed by a settle pass I started after this goal was set. Until I start it, run nothing and wait. The verdict, findings left open and a second pass are not required.
```

The ship and spec condition line is left byte for byte, because `test/workflows.test.mjs:1711` pins it.

A goal cannot start the settle skill (it is not model-invocable), and setting a goal starts a turn at once with the condition as its directive. In that turn no settle skill is loaded, so nothing in the skill can hold it: the model could print the line itself, or read the skill file and work from it by hand. The condition is the one text that turn does have, so the condition says to run nothing and wait. The turns that follow use no tool, Claude Code hands control back with the goal still set, and the person types the settle command.

That is read from the goal page, not run. The doc says so (`not run live`), and the live run is an open question below. *Alternative:* run it before task 1.2. Rejected for this change: it needs an interactive session and a pull request that a pass may push to and comment on, which is the person's to give.

Unsafe conditions added to the doc's list: `merge ready`, `the verdict is MERGE`, `all findings fixed`. Each can stay unmet after a pass that did all it could.

### D22. No CLI line, and no mark for a meter

Spec runs `interlock notify checkpoint` before its line because the spec meter keys on it. The settle meter already ends a run at the drift line (`:861`), and this change adds no step after it that a meter would need to see. Two stops ran no drift line, the failed push under `--create` and the older-CLI stop, so the meter drew a pass whose goal line said it had ended. Both now run the empty-list drift line a stopped answer pass runs. The stop with no pull request needs none: the meter ends a run on the failed lookup itself.

### D23. The `unknown flag` stop of §5f ends the skill

`:460` says "print that line and stop". Two readings:

- **It ends the skill.** Taken. Every stop of the loop is written "stop the loop early", and `:166`, which lists them, does not name this one. The 1.20.0 changelog entry "Keep the CLI at the plugin's version" and `docs/16-upgrading.md:32` say the settle skill "stops". Going on would hand the assessment to the same older CLI, with no verification for the head.
- **It ends the verification only, and the pass goes on to §6.** Then a goal line at that stop would be printed twice.

What it leaves on the pull request: the rounds it pushed, their comments, the ready mark, and any description block of an earlier assessment. The skill said none of this. The pointer now does.

The labels come off. This decision first left them, as a change of behaviour and not of the line. The review of pull request #69 showed why that does not hold: the pass has pushed new commits and may have marked the pull request ready, so an `interlock/merge` label would stand on a head nobody assessed, which the living label requirement exists to prevent, and a merge policy that reads labels never sees the transcript. The stop therefore runs the "assessment stopped" step of §9b, which only removes. `merge-confidence --label-names` is older than `verify exec --record`, so a CLI that refuses the second usually answers the first; when it refuses both, the skill says that the label is from an earlier assessment.

### D24. An earlier pass's line does not meet a later goal

`--answer` and then `--review` in one session is an ordinary flow, and the first pass leaves its line in the transcript. A pull request comment that quotes the line does the same. The line stays fixed (D12), so the condition carries the tie: a settle pass the person started after the goal was set. The evaluator is a model and can misjudge that, so the doc adds that a new session is the surest. A misjudged condition ends the goal early; it runs nothing.

### D25. The doc says an older skill prints none

An older settle skill has neither the line nor the rule to start nothing again, and it cannot be given one now. The doc says to check that the installed skill names the line before setting the goal, and to use `/goal clear` when a goal stays unmet. It pins no version number.

### D11 (carried). What a person still owes never holds the line

In the brief this is about human-only checks under `--tester`. Here it is the same rule in today's terms: a verdict of `HUMAN` or `BLOCK`, a draft left a draft, checks still pending and findings left for a person are all said in the report, and none of them holds the line.

## The text

The block, above the flag table. The suite pins tokens, not these sentences.

> **The goal line.** Every pass ends with `GOAL MET: interlock settle ended its pass.` as the last line of its last message, on a line of its own, one time. It is the same whatever the verdict, `BLOCK` included, and when the assessment stopped. A review loop that stopped early goes on to the assessment, so the line comes at the end of the pass and not at that stop. A step that ends the skill says so where it stops, and the goal line follows that step's own line. The line says the pass ended; it does not say the pull request can merge, which stays with the verdict and the platform. Do not invoke `/goal`, and start no pass, round or step again because a goal is unmet. **It is not printed while the pass waits.** A question waits for the person: which platform (§1), which change (§2), overwriting a hand-written description (§9a). Print no goal line with the question. In a turn the person did not start, such as one a goal starts, repeat the question, run no command and choose no answer for them. Answer a message from the person as usual, and keep the question open until they answer it. While the pass waits for the platform's checks (§5g), a turn that starts goes on waiting and runs no step again.

The pointers:

| Where (`origin/main`) | Words added |
|---|---|
| `:68`, no pull request and no `--create` | after the stop message: `That ends the pass: print the goal line after it.` |
| `:123`, a push that fails under `--create` | `…create nothing, and print the goal line.` |
| `:460`, `verify exec` exits 2 on an `unknown flag` | `print that line, say that this head was not assessed, take off the labels an earlier assessment left …, say that a verdict still in the description is from an earlier assessment, print the goal line, and end the skill`, then what to say when the older CLI refuses the label names too; the words on never recording it as a step's result stay |
| `:501`, every `ANSWER NOT STARTED:` stop | `…say nothing about what it prints, print the goal line, and end the skill.` |
| after `:884`, the end of the closing section | a last paragraph: `Then the goal line, as the pass's last line. It is printed all the same when drift reports nothing.` |

`docs/04-when-it-stops.md`, in "Retrigger and `/goal`": the settle line joins the block at `:293-296`; the sentence above it names settle; the D21 condition goes in a block of its own after the ship and spec one; the unsafe list gains the three conditions. After the condition, two short paragraphs, citing the goal page and stating no number from it:

- **How to use it.** Type the goal first, then the settle command. A goal starts no settle pass: only the person's command starts the skill. An earlier pass's line can be in the same session, which is why the condition names the pass; a new session is the surest. This order was `not run live`. An older settle skill `prints none`: check that the installed skill names the line before setting the goal, and use `/goal clear` when it stays unmet.
- **While a pass waits.** On GitHub the evaluation is put off while the checks wait runs in the background; on GitLab the wait is a poll, so an unmet evaluation starts a turn that goes on polling. An open question costs a few repeat turns, each reading the whole session again, before control returns with the goal still set: answer it or clear the goal. A pass cut short by the person, a crash or a refused tool call prints no line and leaves the goal set.

## Pins

| File | Cases |
|---|---|
| `test/skills.test.mjs` | new, names begin `settle goal line:`. They read the block from `**The goal line.**` to the flag table, and each stop paragraph through the suite's `paragraphHolding` helper |
| `test/workflows.test.mjs` | `docs/04 publishes the retrigger table and safe /goal recipe` gains the settle line and condition; one new case, name begins `settle goal docs:` |
| stay green, not edited | `test/spine/cli-inventory.test.mjs`, `test/spine/settle-meter.test.mjs`, the `answer pass:` cases of `test/skills.test.mjs` |

An assertion that pins a meaning this change alters is updated in the task that alters it, and the update names the assertion and the requirement it now pins. None is known: the change only adds.

## Risks / Trade-offs

- [The model prints the line early, to satisfy a goal] → the block ties it to the end of the pass and names the two waits. A goal's own first turn, with no pass running, is outside the skill's reach, since the skill is not loaded then; the published condition tells that turn to run nothing (D21).
- [The line is read as "ready to merge"] → the block and the doc both say it is not. The verdict block and the labels are unchanged.
- [A pointer is lost in a reword, or a sixth is added at a loop stop] → each of the five is pinned by the token `the goal line` in its own paragraph, and one case counts the paragraphs outside the block that hold it.
- [A compaction drops the block anyway] → it is in the first lines of the file, which is the part that is kept. How much is kept is not measured (open question).
- [Local `main` is behind origin] → the tasks name paragraphs by their tokens, not by line. A lane that runs on the pre-PR copy finds no paragraph holding `every stop` and `ANSWER NOT STARTED:` and must stop, not invent one. `depends-on.json` records the base as `origin/main` holds it, so readiness reads `BASE MOVED:` on a tree that is not level, and task 1.1 checks it first. Bring `main` level; do not record the base again.

## Migration Plan

Nothing to deploy beyond the plugin release that carries the skill. An older skill prints no line, so a goal that quotes it stays unmet there; the doc's condition applies from the release that ships this, and the doc says so (D25).

Undo: revert the commit. The change writes no record and no state, and no reader depends on the line except a person's own `/goal`.

## Open Questions

- **Follow-up, after `answer-a-posted-review-in-settle` is archived:** a MODIFIED delta for its requirement "A stop before the fix round SHALL end the skill" that rewords "As its last step" to "As its last command", keeping every scenario title. Until then a reader of that living spec alone sees a contradiction that only D15 settles.
- **One live pass under a goal, in both orders** (goal first, command first), on a scratch pull request. It would show what the goal's own first turn does when no pass is running. The brief lists this as not run (§9). Until it is, `docs/04` says `not run live`. It changes the condition or that sentence, not the skill.
- **How much of a 73 KB skill a compaction keeps.** The block is placed for the worst case.
- **Answered in the review of pull request #69:** whether the settle meter's run ends after a stop at `:68`, `:123` or `:460`. It ended at the first only (`lib/settle-meter.mjs`, the failed lookup without `--create`). The other two now run the drift line (D22).
