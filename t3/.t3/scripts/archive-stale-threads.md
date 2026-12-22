# Archive stale threads

T3 keeps scheduled tasks only in `~/.t3/userdata/statev2.sqlite`. This is the copy to recreate the task from.

The gate script picks the threads: settled, top level, not pinned, not snoozed, not the target of a scheduled task and with no activity for 90 days. When there are none, T3 skips the run and no agent starts. The agent only archives the ids it is given, 50 per run at most.

- Title: `archive stale threads`
- Project: `.dotfiles`, new thread per run, in the project folder (no worktree)
- Schedule: Mondays at 10:00
- Model: the cheapest one available
- Gate script: `"$HOME/.t3/scripts/stale-threads" 90`

"Run now" skips the gate, so the prompt stops when the list is missing or empty.

## Prompt

```text
Archive the threads listed in ~/.local/state/t3-stale-threads/thread-ids.txt, one thread id per line. A script already chose them; do not look for others or judge the list.

1. Read the file. If it is missing or empty, reply "Nothing to archive" and stop.
2. For each id, call t3_thread_organize with action "archive" and that threadId. If one fails, note its id and error, and go on with the next.
3. Empty the file, so a manual run does not repeat it.
4. Reply with how many threads you archived and the ids that failed. If none failed, settle this thread with t3_thread_organize.

Do not delete threads, edit any other file or commit anything.
```
