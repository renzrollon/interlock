# Replay cases

A replay case measures an agent against work this repository already shipped. The case is a manifest, not a tree: `cases/<id>.json` names a base commit, the tests the shipped commit added or changed (held back), and the files those tests need to pass (the oracle). `node evals/ship/replay.mjs build` writes a manifest only after admission has seen the held-back tests fail at the base and pass at the reference. `docs/14-evals.md` says what a replay case is and how the script is used; this page holds what a person running one must know first.

## 1. The held-back tests are public

The tests an agent is graded on are in this repository's history. An agent that can reach the history, a clone of it, or the remote can read them, and the oracle with them. "Held back" means withheld from the agent's working root, nothing more.

"Held out" is a mark on a case, set from its id alone and by the share the `interlock limits` row for the replay held-out share publishes; this page does not restate that value. It means the case is kept for a later judgement, so tuning against the cases one reads cannot touch it. It does not mean secret: a held-out case's tests are as public as any other's, and the mark proves nothing about an agent that was never told it. Treat a score on a held-out case as unseen only when nobody tuned against it.

## 2. What a boundary has to deny

A scored run starts only with `--boundary <file>`, a JSON list of words put before `sh -c <command>`, with `{root}` replaced by the directory the command works in. It goes before every command the eval agent runs, and before every suite the eval itself runs over what the agent wrote: the visible suite, for its starting counts and for the grade, the control arm's last suite, and the held-back tests. Those suites hold the agent's code, so they run where its commands ran, and the model's credentials are withheld from both. This repository ships none, because the tool differs by machine. Before each arm the runner proves the boundary with probes, plainly and then behind it:

- a marker in the arm's root must be readable;
- a marker in the grading directory, outside the root, must not be;
- the source repository's `package.json` and its `.git/HEAD` must not be;
- `git ls-remote` of each remote of the source repository must fail.

A probe that fails plainly shows nothing, and the arm is refused with that reason. A failed probe gives the arm no signal and names the probe. A command that prints what it was denied and then fails has not been denied it, so the probe reads both streams whatever the exit code.

The held-back tests run in a copy of the finished root, in a directory of its own beside the root, with `{root}` filled for that copy. So the boundary has to let a second directory work the way the root does: a profile that names the root by `{root}` does, and one that allows by default does. Some old cases hold tests that bind a local port, and a boundary that denies the whole network stops those. When a held-back file is red, the eval runs the recorded reference behind the same boundary, after the arm has ended. A file the reference fails there too is unobserved, not unmet: it measures the boundary. To have it graded, let the loopback interface through.

On macOS the one measured on 2026-12-19 was `sandbox-exec` with a profile file that allows by default, denies the network, and denies reads and writes under the grading directory and the source repository. The list was `["sandbox-exec", "-f", "<profile file>"]`; the profile is yours to write for your paths, and it must still let Node run. Prove it with the probes above, not by reading it.

Another copy of this repository on the machine, a second checkout or a worktree, is not something the tool can know about. Denying it is the person's job, in the profile. The probes name only the source repository and the grading directory.

An operator's own agent is refused for a scored replay: its commands do not pass through the boundary.

## 3. The loop arm gives no signal here

The loop's agents call `interlock`, so the boundary has to give them a copy of the package, and the package ships the files the agent is asked to write. For a case of this repository, that copy holds a later version of the reference files. The control arm has no such copy, so the two arms would not be equal.

So for the loop arm the runner checks that `interlock --version` behind the boundary answers the version under test and compares the case's oracle paths with what `package.json` `files` ships. When any is shipped, the loop arm reports no signal with the count, and the control arm is graded. This holds for every case this repository builds from its own history, so a replay of it scores the control arm only until the owner accepts that exposure or a loop is built that does not carry it.

## 4. Running the export through chronometer

`node evals/ship/replay.mjs export --chronometer --out <dir>` writes a harness root: `targets/<name>/target.json`, then per task a `task.json`, `brief.md`, `contract.md` and `allowed.txt`, and `export.json`. The target declaration defaults to `evals/ship/replay/chronometer/target.json`; `--target` names another. chronometer declares no target for this repository, so the declaration is a prerequisite.

1. Export into an empty `--out` that is outside this repository's `evals/` and not under a directory holding `arms`, `tasks` and `targets`.
2. Copy chronometer's `arms/` beside the output, so `<dir>` holds `arms`, `tasks` and `targets`.
3. Run chronometer with `CHRONOMETER_ROOT=<dir>`. Its own `tasks validate` is the judge of the export; this repository's suite does not validate it.

`packageHolds` in `export.json`, per task, counts the reference files the Interlock package also ships, a directory entry of `files` or an exact file both counting. An Interlock arm in chronometer can read a later version of those from its own plugin, so a task with `packageHolds` above zero is exposed in the same way section 3 describes, and its Interlock-arm result is not a clean one. Read it before reading the score.
