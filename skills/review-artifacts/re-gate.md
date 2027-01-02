## A scoped re-gate: `--since <findings file>`

Without `--since` the gate reads the whole change, once. With it, the gate judges the fix rather than the whole change again, so a re-gate costs a fraction of a review and converges:

1. **Re-check each earlier blocker** in the findings file against the revised artifacts. Report each under its own title as cleared, naming the passage that now answers it, or as still open.

   An earlier blocker that the brief names on an `OWNER REJECTED:` line is the owner's call. Do not report it as still open. Write it to the new file as a warning whose title begins `Rejected by the owner:` and whose description names the row. Write the warning of a `carried` line to the new file as it is. Match no ledger row to a blocker yourself: a blocker with no such line is re-checked as before.
2. **Read only what changed since that file was written.** Two branches, chosen by the `RE-GATE:` line the brief printed.

   - **A `Changed since` block is printed.** Its hunks are what changed since the earlier gate: the snapshot the gate kept is compared with the files as they are now. Raise a new finding only in a changed hunk. Context lines, the two unchanged lines either side of a hunk, are there to be read, not reopened. A file the block lists as `unchanged` is not reread, and a passage the earlier review did not flag is not reopened. Run no `git diff` for it.
   - **The `RE-GATE:` line says no snapshot could be used** (none beside the findings file, one unreadable, or one of another change), **or no brief printed at all** (`ARTIFACT BRIEF UNAVAILABLE:`, so there is no `RE-GATE:` line and no `Changed since` block to choose by). Read what git says changed. For a tracked change, the hunks that differ from the commit the earlier gate read (the working tree against `HEAD` when nothing was committed since):

     ```bash
     git diff -- openspec/changes/<change>/
     ```

     For a file `git status --short -- openspec/changes/<change>/` lists as untracked, the whole file. Raise a new finding only in a changed hunk or an untracked file. An unchanged passage the earlier review did not flag is not reopened.
3. **Emit and gate as below**, with the still-open blockers, the new findings and the owner's rejects as warnings in one file. A cleared blocker is left out.
