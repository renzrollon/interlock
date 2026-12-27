# Proposal

## Why

A person who runs Interlock from a phone, through Claude Code's Remote Control or by asking Claude Duet to pass messages on, is stopped at the checkpoint with nothing to read. The checkpoint card prints file paths and counts, the pane and its notification are drawn only on the computer, and nothing asks for a push.

The checkpoint itself is not what is in the way, so it stays. It is an ended turn: nothing waits, and the next message is the answer. That is the state a phone and Duet handle best. It also matters more now that an assistant can message a session: without it, a model could take an idea to a commit with nobody having read what was going to be built.

## What Changes

- **A reading of the change.** `interlock checkpoint <change> --read` prints, from the change's own files, what a person needs to answer the checkpoint without opening one: why, what changes, the choices made for them, what the review found and in which file, and how to answer. A long section is shortened inside its items, so no item is lost. What it cuts or cannot show, it says.
- **The spec run closes with it.** The last message of a run that ends at the checkpoint holds that reading, as printed, so a phone shows it and Duet has it to pass on. It is there with or without a phone connected, because one may connect later. When this run's review gave no verdict, the message says that first.
- **One push, when Remote Control is connected.** The CLI prints the words of the push only then, and they name the change and nothing else. The skill passes them to Claude Code's own push tool one time, and says `PUSH NOT SENT:` with the reason when none went out. Interlock still makes no network request of its own.
- **Only a person starts a ship run.** The ship skill treats a message that Claude Code marks as another session's, an agent's or a channel's as information, not as the person's go. A request the person made starts one run and not a second. The dispatch skill and the `--continue` procedure, which can also lead to a launch, hold the same rule.
- **A guide.** `docs/18-from-your-phone.md` says how to set it up, what reaches the phone, what Duet can and cannot do, and what stops a run started there. The troubleshooting and upgrade pages explain each new line a run can print. The guide keeps apart what Anthropic documents, what users report and what nobody has shown.

Not changed: the checkpoint, what `--continue` and `--batch` do, the card without `--read`, the launch guard, both ship drivers, and `interlock notify checkpoint`. A batch and a `--continue` run that pauses close as they do today, with no reading and no push, and the guide says so. Nothing is sent at the end of a ship run.

## Capabilities

### New Capabilities

- `spec/checkpoint-reading`: the reading of a change that a person answers the checkpoint from. Covers its parts and their order, what it says about a cut or a gap, the words of the push, where the spec skill puts both, and the lines printed when a part did not happen.
- `remote-control`: using Interlock from a phone. Covers whose message may start a ship run, in every skill that can lead to one, and what the guide must say.

### Modified Capabilities

None. The requirements of `spec/checkpoint-card` and `hooks/launch-guard` hold as written.

## Impact

- **Code:** new `lib/checkpoint-reading.mjs` (pure); `lib/checkpoint-cli.mjs` (the flag and its inputs); `lib/gate-reading.mjs` (adds the findings' titles to its result); `lib/limits.mjs` (four published caps); `lib/cli-flags.mjs`; `cli/interlock` (the flag's name and one usage line; the file is size-pinned); `scripts/postinstall-smoke.mjs` (one row).
- **Skills:** `skills/spec/SKILL.md` (section 6 and the push tool in its frontmatter), `skills/ship/SKILL.md` (one rule, and the sentence that authorizes the launch), `skills/dispatch/SKILL.md` (no direct launch, and the ship row), `skills/spec/continuity.md` (one sentence).
- **Tests:** new `test/spine/checkpoint-reading.test.mjs` and `test/spine/remote-control.test.mjs`; additions to `test/spine/checkpoint-cli.test.mjs`, `test/spine/gate-reading.test.mjs`, `test/spine/limits.test.mjs`, `test/spine/cli-inventory.test.mjs`, `test/spine/spec-meter.test.mjs` and `test/skills.test.mjs`.
- **Docs:** new `docs/18-from-your-phone.md`; `docs/02-the-checkpoint.md`, `docs/04-when-it-stops.md`, `docs/07-cli-and-configuration.md`, `docs/13-the-guards.md`, `docs/16-upgrading.md`, `README.md`, `CHANGELOG.md`.
- **Dependencies:** none added.
- **Cost:** the closing message of a spec run grows by the reading, less the items it replaces. No agent is added.
- **Other open changes:** `run-headless-from-intent-to-commit` and `read-linked-issues-into-a-spec-batch` also edit `skills/spec/SKILL.md`, `lib/limits.mjs`, `README.md`, `docs/04` and `docs/07`, and the second edits `skills/dispatch/SKILL.md` too. This change leans on neither and neither leans on it; whichever ships later merges the text.
