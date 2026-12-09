# Verification

Run the commands from the checkout in PowerShell. The automated suite uses fixtures. The live checks require installed, signed-in clients and may use subscription quota, create disposable chats and write local evidence. Use a synthetic project for these checks.

## Automated suite

```powershell
npm test
```

The suite exercises reception and exit, project and chat isolation, execution mode selection, restrictions on scoped files, quota formatting, and reconciliation after a lost acknowledgement.

## Installed plugin and handoff

```powershell
New-Item -ItemType Directory -Force local_dev_work | Out-Null
node scripts/verify-plugin.mjs
node scripts/verify-handoff.mjs --explicit
node scripts/verify-chat-policy.mjs modes
```

The plugin probe inspects the **installed** MCP server, its advertised tools, quota responses and UI resource. The explicit handoff generates a CSV, checks the saved result and compares the final reply to the reviewed text. The mode test compares default execution, agy execution and a return to the default using the same chat.

After reviewing all three hooks in Codex Settings, run `node scripts/verify-handoff.mjs` to include ordinary messages and exit. Use `node scripts/verify-composer-mode.mjs` for slash commands, `node scripts/verify-frontdesk-boundaries.mjs` for context and tool boundaries, and `node scripts/verify-slow-prompt.mjs` for a live wait. The `full` and `limited` modes of `scripts/verify-chat-policy.mjs` cover one-turn native execution and scoped access with denial.

## Context, approval and replay

```powershell
$env:CODEX_AGY_LAB_BASE = Join-Path $PWD 'local_dev_work/labs'
node scripts/verify-live.mjs context local_dev_work/context.json
node scripts/verify-live.mjs permissions local_dev_work/permissions.json
node scripts/verify-depth.mjs local_dev_work/context.json local_dev_work/depth.json
node scripts/verify-approval.mjs local_dev_work/approval.json
node scripts/verify-frontdesk.mjs local_dev_work/frontdesk.json
node scripts/verify-roundtrip.mjs local_dev_work/context.json local_dev_work/roundtrip.json --page-actions=local_dev_work/frontdesk.json
node scripts/preview.mjs local_dev_work/roundtrip.json
```

The context fixture defaults to the GnuTLS diagram distributed with Git for Windows. If it is installed elsewhere, append its path to the context command. For permission checks, compare the host decision, tool result and final file contents.

## Desktop overlay

Run `node plugins/agy/overlay/overlay.mjs self-test` to check control bounds and single-line text at 96, 120, 144, 168 and 192 DPI. Run `.\scripts\verify-help-pointer.ps1 -IsolatedResult local_dev_work/hook-help-pointer.json` to exercise the update button and pending-Hooks banner with real pointer input in a synthetic window.

To verify an upgrade, use an isolated registered checkout with two local release tags. Open **更新** on the older card and verify both version numbers before selecting **安装**. After installation, select **重新检查** in the same window and compare the result with `codex plugin list --marketplace codex-agy-local --json`. This covers removal of the old plugin cache during installation.

```powershell
.\scripts\verify-panel.ps1 local_dev_work/panel.json
node scripts/verify-visibility.mjs local_dev_work/visibility.json chat right-panel chat image-preview chat
node scripts/verify-card.mjs local_dev_work/card.json --panel --resets
```

The first command uses a standalone Windows fixture. For the visibility check, bring Codex to the foreground, open and close the right sidebar, then open and close an image. Hold each state for at least two seconds. The live card probe compares rendered windows, reset counters and provider responses. Keep its output and any captured images local.
