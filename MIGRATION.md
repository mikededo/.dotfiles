# Switching T3 to native providers

This is a manual cutover, not an installer. Do not remove the old client or its data on merge.

## Before updating the installed dotfiles checkout

1. Pause automatic resumption, cancel armed recoveries and verify no limited thread is queued to restart. Changing defaults does not change existing threads. Finish or hand off active threads. Keep the old binary, local session history and credentials private and intact. Save the current revision and preserve unrelated local changes, particularly T3's live settings. Close T3 before changing its stowed settings. Preview the old package's links with `stow -nDv --no-folding pi` from the old checkout. Only unstow that package while it still exists, after checking the preview. Never delete the home directory of a provider.
2. Check native sign-ins independently. Disable Claude extra usage at the provider and verify it is off before starting any Claude session. Confirm that T3 offers the requested model and effort. For a Claude pause, select Sol or Astra for all three defaults before resuming automation. The default for automatic text generation is deliberately not Go: the input can come from work projects.
3. Check scheduled tasks, automatic reviews, project overrides and pinned threads for old model IDs. Keep blocked jobs paused. The hourly `lim dev usage` job still needs a separate change to lim: it reads the old client's credentials. Pause the job until native sampling works. Preserve the existing JSONL; missing samples are not zero usage.

## After updating

- From the installed checkout, restow `agents claude codex opencode mcp fish t3` with the same flags as `setup.sh`. Resolve local T3 setting conflicts by keeping unrelated preferences. Check that the two AGENTS links and Claude's import resolve to the shared instructions. Accept the external import only after checking its path. Keep RTK available to Claude.
- `mcp/.config/mcp/t3-servers.json` is an inventory, **not automatically applied**. Compare it with the servers already in T3. Register missing entries via `t3_mcp_server_update`, passing the name and only the URL or command and arguments. For each account-specific server, pass the intended `projectId` on the first call, never register it globally first. Verify it is absent from an unrelated project. Authorize each account separately and verify its organization with a read-only request from each intended client. Do not copy tokens or assume three names for one URL imply distinct accounts.
- Open a new Codex and Claude thread in a personal repo. Check a vault rule, a project rule, a read-only MCP call, a denied action, resume and one bounded delegation. Verify the actual model and effort. Keep automatic resumption off until every existing thread and recovery target has been checked.
- OpenCode ships disabled. With synthetic data, verify project isolation, including tools, attachments and inherited context. Only enable it in an isolated personal or Finlai project and verify the Go subscription and Flash model before real use. If project-only access cannot be enforced, leave it disabled. Never send Restream, mixed or unknown data to Go.

## Removal gate

The old extensions no longer enforce quota, routing, assignment or the Finlai queue. Test the shared lock with two harmless commands, confirm PR assignment, check the provider spending limit and verify that Restream, mixed or unknown data cannot reach Go. Keep Go off for any context without isolation. Confirm the installed lim can collect each plan without the old auth file, or explicitly retire sampling. Verify the next scheduled run. Only then uninstall the old binary separately.

## Rollback

If a check fails, keep the old client installed and stop T3. Before restoring the saved revision, preview unstowing the changed packages with `stow -nDv --no-folding agents claude codex opencode mcp fish t3`. Remove only migration-owned links while their sources still exist. Then restore the saved revision and local settings, restow the original packages including `pi`, and check for dangling links before reopening T3.
