# Verification

Run the automated suite from the checkout in PowerShell or Terminal. The live checks require installed, signed-in clients and may use subscription quota, create disposable chats and write local evidence. Use a synthetic project for these checks.

## Automated suite

```powershell
npm test
```

The suite exercises reception and exit, project and chat isolation, execution mode selection, restrictions on scoped files, quota formatting, and reconciliation after a lost acknowledgement.

## Kiro and Crew

After installing both plugins and personally reviewing the three hooks, run `npm run verify:kiro`. Also run `node scripts/verify-kiro-relay.mjs --installed --auto-only` to test ordinary messages without a test instruction selecting the tool. Verify both messages use the same native session and that exiting returns the synthetic chat to Codex. Add `--assignment` instead of `--auto-only` to verify that a one-turn Kiro assignment writes the requested text and a quoted example leaves execution off.

On Windows with Crew installed, use `npm run verify:crew` for the two-turn submit and status flow. Run `node scripts/verify-crew-live.mjs --live` separately to check process lifetime and cancellation. Each live probe may consume subscription credits. [Kiro acceptance record](VERIFICATION-KIRO-1.1.0.md)

## One-turn assignments

Run `node --test test/assignment*.test.mjs` for synthetic protocol, caching and error checks. On Windows, run `node scripts/verify-assignment.mjs` with the three previously reviewed Hooks to test the checkout, then use `--installed` after installing. This creates a disposable workspace-write chat. Check the running version, one approved edit and readback by agy, no actions on a quoted and negated example, and a separate default Codex tool call followed by agy review. Each turn must show one final reply matching the stored receipt. Inspect the sanitized report under `local_dev_work/assignment-*/report.json`.

A fresh reference ties a routing decision to its request. It grants no permission. The model interprets user language. Test natural phrasing and negation against the real model separately from simulated protocol frames. Legacy quotes and exceptional handoffs from agy execution use a separate, tool-free semantic check. Exercise a stale reference, a false assignment, a forbidden handoff and malformed output separately. Only the last case should appear as a format error.

## Media limit and recovery

Use synthetic inputs and keep evidence in the ignored `local_dev_work` directory. The chat tests require all three installed Hooks ready. They never grant trust. Check the running worker and hook versions separately, since a checkout can use a different hook version from the one installed.

```powershell
node scripts/verify-handoff.mjs --checkout --multi
node scripts/verify-image-chat.mjs
node scripts/verify-multi-image.mjs
node scripts/verify-recovery-once.mjs
node scripts/verify-media-recovery.mjs
node scripts/verify-receipt-ui.mjs
```

- The handoff test exercises nine turns with real Codex and agy. Check the CSV totals, the saved result, repeated questions in separate turns, reception on/off and one final message per turn.
- The image chat tests three shuffled repository images and two follow-ups at the normal budget. Compare the actual responses with the saved receipts and inspect the media ledger. The separate multi-image test uses real agy with a deliberately lowered 600 KiB relay budget. Require two read-only batches, one copy per image, correct order, lettering and follow-up, and no tool calls.
- The recovery test requires Python on PATH. It injects media and formatting failures after real agy responses in a disposable plugin copy. Check the disk after each turn. A write followed by a media error leaves one line. A text-only attempt recovers once with no new line. A second authorized append followed by formatting repair leaves two lines total. Resubmit and review each turn again, checking cache hits and a single visible final.
- The media recovery test uses a simulated ACP peer with real Codex. Two consecutive media errors must stop recovery, yield one failure receipt and detach the failed session. The next two turns must use the same new session.
- The receipt UI check uses the real MCP page in headless Edge on Windows with a simulated host and clipboard. Check original text, sanitized diagnostics and unavailable or stale receipts.

For an optional provider-limit probe, add `--live` to the media recovery command. To exercise an updated registered plugin, also add `--installed`. This probe repeats public icons beyond the historical 24 MiB threshold. A CLI that accepts this payload cannot establish the recovery path with this probe. Record that separately from fault injection. Run `node scripts/verify-edited-ppt.mjs --native` on Windows to check ordinary document reads in the native worker. The document reader tests use an existing Python 3.9+ installation and skip the optional PDF case if pypdf is unavailable.

## Hook package and upgrade checks

On Windows, run `node scripts/verify-windows-update.mjs` with a local `v0.9.0` tag, Git and Codex CLI. It exercises the published updater against a disposable release remote with PowerShell restricted in child processes. Check the real registration, installed manifests and three pending hook reviews. A damaged cached page must fail verification and report the installed version. After restoring the fixture, a second update must return `current`. Development tests run separately from the installer.

On Windows, run `node scripts/verify-native-upgrade.mjs` with local Git tags `v0.8.2` through `v0.8.5`, `v0.9.0` and `v0.9.1` available. The script keeps existing connections open as the installer migrates the profile and repairs a missing compatibility entry. Check that each older connection can still read its matching resources and report its compatible worker version. Open a new window for the major upgrade. A compatible 1.0 patch can take over a 1.0 connection on idle restart. The initial handshake and tool catalog remain fixed for each connection. No sign-in, model call or hook approval is required.

The installer verifies the release digests of workers from 0.8.3 through 0.8.5, including previously migrated entries with a verified backup. It saves the original `server.mjs` as `Original-<digest>.bak` in the runtime directory before adding a compatibility check to the old entry. Older installers may require the matching original file to be restored before a downgrade.

For a signed-in check, pass `--native` to `scripts/verify-edited-ppt.mjs` on Windows using the same prerequisites as the edited-message test below. This selects the bundled bridge, an isolated worker snapshot and its generated catalog for both ordinary messages. The default still tests the portable entry.

Run `node scripts/verify-hook-upgrade.mjs` with an installed Codex CLI. The fixture uses a temporary profile, marketplace and checkout. It migrates a legacy package, retries the installation, upgrades only the main plugin, then upgrades the hook companion. It reads `hooks/list` after each step. The three keys and full hashes must survive a main-only update. Changing the hook package must change all three hashes. The fixture also removes the disposable main plugin and checks that the companion detects its absence. It never writes trust decisions. The macOS workflow runs this check on both architectures.

For a live installation check, use `node scripts/install.mjs --check-hooks --json` in the target project. Confirm actual review status separately. Fresh profiles should require review. Only the user can approve the three hooks. After a user-approved install, repeat the check after a main-only upgrade and verify all three remain ready.

The `agy-hooks` package includes its own reviewed dependency snapshot. Its entry point reads the main plugin's enabled state and skill path, without importing or executing code from that plugin. Keep normal app releases out of `plugins/agy-hooks/`. If a shared hook dependency changes, review the change, run `node scripts/package-hooks.mjs --sync` and increment the companion's own manifest version. Run `node scripts/package-hooks.mjs` to compare the bundled copies. The 1.1.0 companion contains an exact copy of the shared modules. The Mac desktop log path is part of its reviewed snapshot. The main service loads its decision logic separately. The installer never regenerates the snapshot. The main plugin, package, MCP service and UI continue to use the application version.

## macOS

Run `node scripts/verify-mac-chat.mjs` for synthetic Accessibility trees, the board's refresh and reception actions, the Swift-to-Node protocol, draft, screen-coordinate and quota checks. The test reads back the switch history in an isolated database. The [1.0.0 verification report](VERIFICATION-MACOS-1.0.0.md) separates device tests from fixtures.

Run `node scripts/verify-mac-dock.mjs --multi-window` to exercise the native AppKit panel against simulated focus, movement and obstruction events. Use `node scripts/verify-mac-dock.mjs --live` on an authorized desktop to compare an installed panel with the focused chat card. The live check requires a visible Sources, Changes or Outputs card.

For desktop acceptance, use two disposable local chats in different projects and separate windows. Give them the same title. Enable agy in one chat and leave the other on Codex. Alternate focus without navigating. Check the selection and position at each switch. In the other chat enable agy on the board, verify an ordinary message, then select Codex. Switch back to the first chat and verify its selection stayed on agy. Repeat in standalone mode without a right-hand card. Record any ambiguous cases separately from successful switches.

The v0.9.1 Apple Silicon acceptance record covers installation, a real release upgrade, native reminder buttons and both providers’ quota windows. With personal subscriptions and reviewed hooks, the installed relay handled unprefixed messages, a file handoff, verbatim review and exit in disposable Codex chats. [Mac acceptance record](VERIFICATION-MACOS-0.9.1.md)

The [macOS workflow](../.github/workflows/macos.yml) targets Apple Silicon and Intel. It uses a temporary home directory, a checkout with spaces in the path and a local Git remote. The installer registers the marketplace with the Codex CLI, compiles the native board and its versioned helper and checks the app signature. Require `mac-board` to be `ready` in the post-check. The job loads the cached MCP service and exercises the updater against the local remote. The agy stand-in only tests executable discovery. A passing job leaves provider sign-in, real subscription responses, Accessibility grants and visible UI behavior unverified.

For a focused local check, run `node --test test/install.test.mjs test/mac-board.test.mjs`. The Mac lifecycle test uses a short-lived stand-in for the GUI process. It checks repeated start, an upgrade with a previous process still running, restart, profile isolation, login preferences and preservation of custom files. It never registers a real login item. Use `CODEX_AGY_QUOTA_WORKER=1` in disposable command-line probes to suppress automatic board startup.

For a signed-in desktop check on macOS 13 or later, use Apple Command Line Tools or Xcode and a disposable project.

1. Check that `version` is `1.1.3` and `hookVersion` is `1.1.0`. Open a new Codex window, review the updated hooks and verify all three in the target project. Never edit trust decisions in a test.
2. Verify the menu bar icon, standalone quotas, refresh and update check without Accessibility access. Compare both providers’ windows with the local URL from `node scripts/quota-panel.mjs`. Keep raw account details and quota readings out of public reports.
3. With Accessibility enabled, check that the board follows the focused window across displays. Verify that unknown chats and ambiguous drafts have no writable selection. Test docking with the right panel closed. Switch away or expand a right-side panel to check that the board does not cover it.
4. In a disposable chat, send `/agy` and then an ordinary message requesting a test word. Verify the reply, send `/agyoff` and check that reception is off. Test login startup only when requested. After an upgrade, compare `version` and `loadedVersion` from `node scripts/install-mac.mjs status` before and after restarting the board.

## Installed plugin and handoff

```powershell
New-Item -ItemType Directory -Force local_dev_work | Out-Null
node scripts/verify-plugin.mjs
node scripts/verify-handoff.mjs --explicit --multi
node scripts/verify-chat-policy.mjs modes
```

The plugin probe inspects the **installed** MCP server, its advertised tools, quota responses and UI resource. The explicit handoff generates a CSV, checks the saved result and compares the final reply to the reviewed text. The mode test compares default execution, agy execution and a return to the default using the same chat.

After reviewing all three hooks in Codex Settings, run `node scripts/verify-handoff.mjs` to include ordinary messages and exit. Use `node scripts/verify-composer-mode.mjs` for slash commands, `node scripts/verify-frontdesk-boundaries.mjs` for context and tool boundaries, and `node scripts/verify-slow-prompt.mjs` for a live wait. The `full` and `limited` modes of `scripts/verify-chat-policy.mjs` cover one-turn native execution and scoped access with denial.

Use `node scripts/verify-handoff.mjs --multi` for the full ordinary-message sequence. It adds a Markdown follow-up and two identical requests. Verify one final per input, one read and one write for the entire job, and no replay of a completed receipt. The explicit variant exercises the signed-in clients even while automatic hooks await review. It cannot establish that the host ran the hooks.

Run `node --test test/delivery.test.mjs test/drafts.test.mjs` for synthetic callback, formatting and draft-route cases. On Windows, run `.\scripts\verify-tray.ps1` to click reception on an isolated blank draft. In a fresh disposable desktop chat, check the two switches before typing, cancel and re-enable reception, then submit a short message without a prefix. Verify the choice followed only that chat. Repeat with another project and compare hook status separately.

## Full execution after editing an interrupted turn

Run `node --test test/chat-policy.test.mjs` for offline coverage. The fixtures exercise both supported rollout names, interrupted and completed turns, the next turn before its context arrives, mismatched projects, and restricted profiles. Failure messages must omit paths and identifiers.

The live test requires signed-in local subscriptions, the three previously reviewed hooks, Python with `python-pptx` for the test data, and a Codex host that supports `thread/revert`. On Windows use the desktop executable for this test. The Windows run for 0.8.2 used Codex 0.178.0-alpha.5 and agy 1.5.31. The older CLI on PATH may only support a different rollback operation.

```powershell
$env:CODEX_AGY_CODEX_BINARY = Get-Process -Name codex |
    Select-Object -ExpandProperty Path -Unique |
    Where-Object { $_ -like '*WindowsApps*\resources\codex.exe' } |
    Select-Object -First 1
node scripts/verify-edited-ppt.mjs
```

The script starts a disposable local chat using a thread-specific MCP server from the checkout and a separate state database. Codex interrupts a placeholder, reverts it, and chooses the revised file. The test sets the chat's full execution preference through the same registry used by the card. Both subsequent messages use automatic reception without a slash command. The script archives the test chat after the run and keeps the private report under `local_dev_work/edited-ppt-*/report.json`.

Each round generates two 28-slide PPTX files with new random values. Only the read-only command `python read_slides.py` is requested. Its source contains no answers. Check that the two slide 11 titles and the two entries under C on slide 28 match the current files. Require a native permission decision, a completed command, unchanged hashes during the read, one exact receipt, and no host command or file change. The script tests text extraction with a supplied reader. It does not test slide rendering or visual matching.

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

## Windows tray and standalone window

Rebuild the [product icon](brand/README.md) with `./scripts/pack-icon.ps1` after changing its transparent master. The automated suite checks the manifest, exported PNGs and all 16 ICO frames in the native binary. The native card fixture requests both window icons from the running card and settings dialog, checks for blue and teal pixels and transparent corners, and checks the card's pixel dimensions against its actual DPI.

With `-CodexChat`, the fixture samples visible card windows above the original Codex window throughout the switch. The three cases use a short menu visit, a menu held beyond the foreground scan lifetime and a long visit to settings. A missing, minimized or covered card fails the test. Verify that only the standalone card remains after the transition. Results describe sampled Win32 windows. Individual compositor frames can fall between samples.

On Windows x64 use PowerShell 7. Rebuild with `./scripts/build-native.ps1` and compare the SHA-256 of `plugins/agy/native/relay-x64.exe` with the [0.7.2 release notes](RELEASE-0.7.2.md) when using the same toolchain. Run `node scripts/verify-native.mjs` for isolated plugin registration, actual Codex discovery, 10 stdio connections, cold requests, worker exit and subsequent requests. Run `./scripts/verify-native-card.ps1` to exercise the production native host, disposable window settings, synthetic quota data, Win32 button and menu messages, explicit minimize and restore, card recovery and tray shutdown. These fixtures leave the user's chat modes and login preferences intact. The older panel and update fixtures below exercise the shared WinForms implementation.

For the focus regression, put a titled Codex chat in the foreground, close any image preview or right sidebar and leave the pointer idle. Run `./scripts/verify-native-card.ps1 -CodexChat` on the unlocked desktop. It checks the unpinned window's stacking order, clicks the body of the disposable card with the mouse, checks for a live header after focus changes and tests a switch against a synthetic worker. The worker replies only after the native reader has reconfirmed the foreground chat. The test also checks read-only display while settings has focus and restores docking through the card menu, settings and tray using Win32 control messages. The fixture uses a separate window configuration and startup directory.

Use `node scripts/verify-plugin.mjs` for live plugin and quota checks. With the desktop in the foreground and a temporary session tray, run `node scripts/verify-card.mjs local_dev_work/card.json --resets`. Restore the original lifetime when done. Keep quota details, screenshots and real identifiers local.

Use an interactive Windows session. Run `.\scripts\verify-tray.ps1` from the checkout and leave the mouse idle until the fixture closes. It compiles an isolated native executable, redirects its profile and Startup folder, and checks the HWND before each real pointer action. Its independent window uses synthetic quotas and switch handlers. It saves the runtime views W1 (ready), W2 (unrecognized), S1 (settings), T1 (menu) and `tray.json` under `local_dev_work/tray-check`. Keep these outputs local.

For 0.6.3, run the window checks from PowerShell. The first command uses native control events and synthetic update results. The second uses a real pointer on the isolated update window and needs an unlocked desktop. Neither installs a release.

```powershell
.\scripts\verify-tray.ps1 -UpdateStates -ResultDir local_dev_work/update-states
.\scripts\verify-tray.ps1 -UpdatesOnly -ResultDir local_dev_work/update-pointer
```

Compare A and W1 with U-current and U-available. Check U-dark, U-busy, U-retry, U-updated and U-failed. Verify the drag area excludes the close button, an active install cannot be closed, retry retains the selected version, a long failure scrolls, and the compact layout returns after recovery. Inspect `updates.json` for the input mode, layout checks at five scales and the two hook scopes. Run the regular tray and panel checks separately.

For 0.6.2, the first run starts the isolated tray before any other fixture window. The test clicks the child process's gear with a real pointer, verifies the native settings handle is visible and in the foreground, and checks that the center of the dialog accepts input. It then covers, minimizes, moves and hides that same form. Restoring it must keep unsaved choices without pinning the window. A simulated interrupted docking probe checks that a queued settings request survives. When testing the installed card, click the gear and verify the settings window is on the same display. Cancel without saving.

For 0.6.1, also inspect A (settings with follow mode), S2 (docked controls), M1 (display menu), W3 and W4 (draft with and without verified project hooks), and the docked crops at three widths. The tray fixture operates an isolated child executable and checks that its gear reaches the same settings form as the tray. The foreground selector cases use synthetic Windows controls. In a disposable desktop session, select a local project on a new page and compare the hook result with the project before sending the first message. Starting in 0.8.1 a uniquely identified local draft also shows the two switches. Verify both window modes and a second window with a different project.

The fixture covers minimize and restore, topmost state, off-screen recovery, cancel, sign-in conflicts, follow-mode timing, preview, saving a display change and restarting a terminated card while the menu can still launch the updater. The menu tests invoke native menu items. They do not restart Explorer or log out of Windows. For manual testing in a disposable desktop session, try both displays with each startup mode. Verify that only one icon appears, that closing the last Codex window obeys the saved lifetime, and that a manual exit persists across plugin reconnects. Check another monitor, keyboard navigation, high contrast and a real sign-in separately.

Run `node --test test/foreground.test.mjs` for synthetic chat registration, latest-request scheduling, stale clicks and delayed project hook results. Use test accounts for live switch changes. Record toolbar lookup, host registration and end-to-end display times separately.

## Desktop overlay

Run `node plugins/agy/overlay/overlay.mjs self-test` to check control bounds and single-line text at 96, 120, 144, 168 and 192 DPI. Run `.\scripts\verify-help-pointer.ps1 -IsolatedResult local_dev_work/hook-help-pointer.json` to exercise the update button, pending hook steps, retries with and without a recognized chat and click-through with real pointer input in a synthetic window.

Open the new update dialog after the upgrade. In a disposable profile, compare the three installation checks with `node scripts/install.mjs --check-hooks --json`. Change a hook to disabled in that profile and recheck. Temporarily point the disposable checkout at an unavailable local remote and confirm the version error leaves the local checks visible. Restore the local remote and recheck.

To verify an upgrade, use an isolated registered checkout with two local release tags. Open **更新** on the older card and verify both version numbers before selecting **安装**. After installation, select **重新检查** in the same window and compare the result with `codex plugin list --marketplace codex-agy-local --json`. This covers removal of the old plugin cache during installation.

```powershell
.\scripts\verify-panel.ps1 local_dev_work/panel.json
node scripts/verify-visibility.mjs local_dev_work/visibility.json chat right-panel chat image-preview chat
node scripts/verify-visibility.mjs local_dev_work/controls.json chat-controls
node scripts/verify-card.mjs local_dev_work/card.json --panel --resets
```

The first command uses a standalone Windows fixture. For the visibility check, bring Codex to the foreground, open and close the right sidebar, then open and close an image. Hold each state for at least two seconds. The live card probe compares rendered windows, reset counters and provider responses. Keep its output and any captured images local.

For `chat-controls`, leave a uniquely named local chat in the foreground with the right sidebar closed. The probe requires a visible card with a confirmed chat and records hook readiness separately. It never changes the chat settings. Use the handoff check above to test reception after approving the hooks.
