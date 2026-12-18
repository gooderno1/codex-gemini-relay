# Codex Gemini Relay

[简体中文](README.md) · English

**Plan with Gemini in Antigravity CLI. Build with Codex. Review the result in the same chat.** An unofficial Codex Desktop plugin for macOS and Windows, version `1.1.2`.

This project started with a frustration using GPT-6.2 in Codex. The code was useful, but its explanations could be harder to follow than the task itself. With Gemini selected in Antigravity CLI (`agy`), you can talk through the problem in plain language and let Codex get on with the implementation.

```text
You → agy clarifies the request and plans the work
    → Codex executes in the current chat and returns evidence
    → agy checks the result, asks for fixes if needed, and replies to you
```

For example, send `/agy Read the sample CSV in this folder and summarize hours by project.` Codex can read the file with the tools available in your chat. The report goes back to agy for review. You can also switch a chat to full execution, where agy does the work and reviews it.

**Choose Kiro for this chat or for one task.** Use `/kiro once` to delegate to Codex and have Kiro verify the result, `/kiro review` for independent feedback, or `/kiro` to keep reception on until `/kirooff`. The Windows Crew integration runs isolated text jobs in the background. [Kiro and Crew guide (Chinese)](docs/KIRO.md)

## Install

**The main plugin is at 1.1.2. The hook companion stays at 1.1.0.** Open **File → New Window** and review pending entries in **Settings → Hooks**. Earlier windows retain their own tool list. Verify all three hooks and send an ordinary message after selecting a provider.

### 🤖 Install with AI

Copy this into Codex or your preferred coding assistant:

> Install Codex Gemini Relay 1.1.2 on this account. Use the local checkout if provided, otherwise clone https://github.com/gooderno1/codex-gemini-relay. Follow docs/AI_INSTALL.md, run the checks, install and verify, then report the component installation, actual hook status and any desktop steps I need to finish.

The [AI installation guide](docs/AI_INSTALL.md) documents machine-readable results and recovery steps. See the [1.1.2 release notes](docs/RELEASE-1.1.2.md).

### From macOS Terminal or Windows PowerShell

Use Git, Node.js with built-in SQLite (22.x from 22.13, or 23.4 and later), Codex Desktop, the Codex CLI and at least one of Antigravity CLI or Kiro CLI. We recommend Node.js 24 LTS. Sign in to your chosen clients. When using agy, select Gemini and leave overage credits off. Installation and updates work without npm. The plugin uses the CLI's model selection. The desktop controls and agent instructions currently use Chinese.

From the checkout, run `node scripts/install.mjs --check`, then `node scripts/install.mjs`. After a successful install, continue at step 2. To install manually, start at step 1. Those commands install the portable entry. For the Mac board, also run `node scripts/install-mac.mjs install`.

1. Open a terminal in the checkout and run:

   ```powershell
   codex plugin marketplace add .
   codex plugin add agy@codex-agy-local --json
   codex plugin add agy-hooks@codex-agy-local --json
   node scripts/install-desktop-skill.mjs
   ```

2. In Codex, open **File → New Window** and select your chat. If all three hooks are ready, continue to step 3. Otherwise open **Settings → Hooks** and check the agy hooks for registering the message, checking handoff and tool order, and checking the final reply. Automatic routing of ordinary messages needs all three. You can try an explicit `/agy <task>` first.
3. Type `/agy`, select `prompts:agy` if the picker appears, append your task, and send. The installation ID stays `agy@codex-agy-local`.

### Mac menu bar and quota board

The native board requires **macOS 13 or later** and Apple Command Line Tools or Xcode. On a first install without a compiler, the CLI and web quota panel are available. Run `xcode-select --install`, complete setup, then rerun `node scripts/install.mjs`. The installer builds the app and file helper for the local architecture. Confirm that `mac-board` is `ready` on the next check.

1. Open a new Codex window. Loading the desktop plugin starts the board. To open it directly, run `node scripts/install-mac.mjs start` from the original checkout or double-click `~/.codex/codex-agy-mac/Codex Gemini Relay.app`. If you set `CODEX_HOME`, use it in place of `~/.codex`.
2. Click the rings in the menu bar to show or hide the quota board. Right-click to check for updates or open window settings. The board refreshes about every two minutes while visible. See **使用帮助** for refresh details. You can keep a standalone window on top, remember its position or dock it in Codex. Choose **吸附在 Codex 内** to align the board with the Sources, Changes or Outputs card on the right of the chat. The board leaves a 12-point gap below the card and uses a compact layout when space is narrow. If it cannot find enough clear space, it moves out of the way. Right-click the menu bar icon to see why. The board retries automatically when you enlarge the window or close an obstructing preview. It remembers your choice when reopened.
3. Quotas and updates work without Accessibility access. For chat detection and docking, allow Codex Gemini Relay under **System Settings → Privacy & Security → Accessibility**. Keep a single Codex window open with the target chat in front. Switches require a unique match between the foreground window and a local chat or draft. For multiple windows, conflicting titles or an uncertain match, use `/agy`, `/agy <task>` or `/agyoff` in the intended chat.
   Select **agy** to enable reception in the current chat, or **Codex** to turn it off. A chat enabled with `/agy` should already show agy. If the board reports a missing window record, switch to another chat and back. The controls also work in standalone mode.
4. The default lifecycle follows Codex. Choosing **退出组件** pauses automatic startup until the next host session. An explicit `start` opens it again. Save **登录后常驻** in window settings for menu-bar startup at the next macOS login, or use `node scripts/install-mac.mjs login-on` and `login-off`.
5. Run `node scripts/install-mac.mjs status` to compare the installed `version` with the running `loadedVersion`. After an upgrade, use **重新启动看板** or `node scripts/install-mac.mjs restart` if the previous version is still running. For web access, run `node scripts/quota-panel.mjs`, open the local URL and press Ctrl+C to stop the server.

**To uninstall on a Mac**, send `/agyoff` in participating chats and run the following commands from the original checkout. Chat data and window preferences remain on disk.

```sh
node scripts/install-mac.mjs uninstall
codex plugin remove agy-hooks@codex-agy-local
codex plugin remove agy@codex-agy-local
codex plugin marketplace remove codex-agy-local
```

## Update an existing installation

**If 1.1.0 failed at `verify-tests`**, click **重新检查** and install 1.1.1, even if the current version now reads 1.1.0. Keep your PowerShell policy and existing installation. Open a new window and review only pending hooks. [Release notes](docs/RELEASE-1.1.1.md)

**1.1.0 adds Kiro and Crew.** Use a new window after upgrading. [Release notes](docs/RELEASE-1.1.0.md)

**1.0.4 keeps the Mac board docked as you switch pages.** Settings, updates and help stay on the right side of the chat. The home page adjusts its height to fit the content and uses fewer accent colors. Refresh timing now appears in **使用帮助**. After updating, click **重新启动看板** to load the patch. [Release notes](docs/RELEASE-1.0.4.md)

**1.0.3 changes where the Mac board docks.** It follows the built-in card on the right side of the chat and uses the space below it. The board switches to a compact layout in narrow spaces and steps aside when it cannot fit. After updating, click **重新启动看板** to load the patch. [Release notes](docs/RELEASE-1.0.3.md)

**1.0.2 fixes the Mac board falling behind when you drag the Codex window.** The board retries registration for window notifications and explains why docking is paused. This release also adds a tool for testing on a physical Mac. After updating, click **重新启动看板** to load the patch. Approved 1.0.0 hooks need no further review. [Release notes](docs/RELEASE-1.0.2.md)

**1.0.1 updates only the main plugin.** Click **更新** on the board to check for a stable release and **安装** to install the displayed version. Open **File → New Window** in Codex and verify hook status in the target chat. Approved 1.0.0 hooks need no further review. [Release notes](docs/RELEASE-1.0.1.md)

**1.0.0 adds the Mac menu bar, chat controls and scoped file operations.** When upgrading an older hook companion to 1.0.0, review pending entries under **Settings → Hooks**. [Release notes](docs/RELEASE-1.0.0.md)

**0.9.1 lets you choose the executor in your own words.** agy interprets the current message. The relay checks which request the choice belongs to and enforces the chat’s permissions. Replies distinguish routing issues from malformed output and report any recorded activity. [Release notes](docs/RELEASE-0.9.1.md)

**0.9.0 reduces media overload and protects completed work during recovery.** The relay tracks images per session, fetches older images on demand and splits large sets into read-only batches. A media error permits one fresh-session retry only before any tool or approval activity and subject to the other safety checks. Open **订阅额度 → 查看本聊天最近回执** in your chat to copy the original reply or sanitized diagnostics. [Release notes](docs/RELEASE-0.9.0.md)

**Upgrading an older hook companion to 0.8.2 requires review.** Open a new Codex window from the File menu and review all three entries under Settings → Hooks after the update.

**0.8.5 brings media recovery to already open Windows chats.** Idle connections can pick up a compatible upgrade on their next call. Check the running version in the `workerVersion` field of `agy_status`. [Upgrade notes](docs/RELEASE-0.8.5.md)

**0.8.4 recovers from an overloaded agy media history.** After the limit warning, send your next message in the same Codex chat. The plugin starts a fresh agy session with the Codex history available. Check any previous effects before requesting further work. The plugin does not replay the interrupted task. [Recovery details](docs/RELEASE-0.8.4.md)

**0.8.3 fixes `Transport closed` in Windows chats after a plugin update.** New connections keep their own runtime files. If a previously disconnected chat still reports the error, finish other tasks, quit Codex completely and reopen the chat. Check for any completed work before resubmitting a request. The hook companion stays at 0.8.1 and retains existing approvals. See the [release notes](docs/RELEASE-0.8.3.md).

If the 0.4.4 updater reported “Use Node.js 24+ with node:sqlite”, select **重新检查** and install 0.5.2 or later. You can retry from the same checkout even if the previous update downloaded the source. If Node is too old or SQLite is unavailable, install Node.js 24 LTS with built-in SQLite and run `Update.cmd` in the original installation folder.

**On Windows, click 更新 (Update) in the top-right corner of the quota card.** From version 0.6.0 you can also right-click the tray icon and select 检查更新 (Check for updates). Compare the installed and latest stable versions, then select 安装 (Install) for the displayed version. The window reports the installation result and hook readiness. Long messages scroll. Select text or right-click the message to copy it. Open **File → New Window** in Codex to load the update. You can also double-click `Update.cmd` in the original installation folder or ask Codex to update the plugin.

Run `node scripts/update.mjs --check` to check versions and installation-directory hooks or `node scripts/update.mjs` to apply the latest `vX.Y.Z` tag from the checkout's origin. From 0.5.3, unstaged edits and untracked Markdown or TXT notes in the root or under `docs/` can stay in place if the release leaves those paths unchanged. Other changes pause the update and the dialog identifies affected files. For an older updater blocked by local edits, see the [one-time upgrade steps](docs/RELEASE-0.5.3.md).

After upgrading from an older build, reopen **更新** from the new quota card. The update dialog checks all three hooks for the installation directory. The card checks the selected chat's project, which can differ.

**First update from 0.4.0.** Once the v0.4.1 tag is published, run these commands once in PowerShell in the original Git checkout to obtain the updater:

```powershell
git fetch origin tag v0.4.1
if ($LASTEXITCODE -eq 0) { git merge --ff-only --no-autostash --no-overwrite-ignore v0.4.1 }
if ($LASTEXITCODE -eq 0) { node scripts/update.mjs }
```

## In the chat

| Control | What it does |
| --- | --- |
| `/agy` or `/agy <task>` | Enable this chat alone, optionally sending its first task. Subsequent messages can use plain text. |
| `/agyoff` or `/agy off` | End reception in this chat. Codex answers the next ordinary message. |
| **本聊天由 agy 接待** on the quota card | Toggle reception for the foreground Codex chat. Use the slash command when the card cannot distinguish two chat titles. |
| **agy 全量执行** | Let agy execute and verify tasks from the next turn. Turn it off to restore Codex as executor. You can also explicitly request agy execution for one task. |
| **?** and the Hooks row | Toggle instructions. Select the row to see pending steps or refresh the check. Closing the instructions checks again. |

The quota card shows both switches as soon as it can identify the foreground draft. Turn on **首条起由 agy 接待** to include the first message. You can cancel before sending. The choice follows only that draft into its local chat. The card checks hooks for a known project before submission. With no project selected, the check runs on submission. Use `/agy <task>` if the card cannot disambiguate multiple windows or projects.

After a final message appears, the relay will not ask Codex to repeat it. A substantive difference from the saved receipt triggers a warning. Only a confirmed missing message can trigger one recovery from the cache. Repeating a question in a new turn still produces an answer.

## Data and permissions

Enabling reception sends the task, available history of **this chat** (including earlier messages), and supported original images to your signed-in Antigravity session. The bridge also reads applicable project instructions and supported tool records. During review, agy receives results and relevant tool evidence. Use a fresh chat if you want to limit the history you share. The plugin runs on your PC; both providers still process the requests made through their services.

The local registry stores chat mode, session mappings and replies in `~/.local/state/codex-agy/state.sqlite` on Mac and `%LOCALAPPDATA%\codex-agy\state.sqlite` on Windows. Exiting reception stops future automatic handoffs. Existing records remain on disk. Each task uses the active chat's permissions and approval decisions. In supported restricted macOS and Windows sessions, agy's scoped file interface handles one UTF-8 file of up to 256 KiB per operation. Read-only sessions allow reads.

## Windows tray, quota card and removal

Version 0.7.2 brings the [blue and teal rings](docs/brand/README.md) to the tray, standalone card, settings and updater. When you undock, the docked card remains visible until the standalone window has painted its first frame.

On Windows x64, version 0.7.0 keeps the tray, card, foreground reader and MCP connections in small native processes. Drawing, dialogs, quota checks and tool calls start workers on demand. Use the repository installer or updater. Running only `codex plugin add` keeps the portable Node entry. Confirm that `native-entry` is `ready` with `node scripts/install.mjs --check --json`. See the [measurement report](docs/MEMORY-0.7.0.md).

On the card, select **吸附** (docked) or **独立** (standalone) to change and save the display mode. On the narrow card, open the menu on **订阅额度**. The gear opens the same window settings as the tray. Both controls work before chat recognition.

The standalone card stays above the active Codex window. Turn on **窗口置顶** in settings to keep it above other apps as well. To dock again, choose **独立 → 吸附在 Codex 内**. Close the right sidebar or image preview first.

Once the desktop plugin loads, find **Codex Gemini Relay · 订阅额度** in the Windows notification area or its **∧** menu. The tray icon stays registered while the component runs. Left-click to view quotas. Right-click for the following actions.

| Menu command | Action |
| --- | --- |
| 检查更新 | Check for updates, even when the card is unavailable. Installation requires a separate click. |
| 切换到独立窗口 / 恢复吸附 | Save your choice of standalone or docked display. Drag the title to move the window, resize it from either side, or click × to hide it. Return to a Codex chat before docking again. If docking fails, the standalone window remains available. |
| 窗口设置… | Choose display and startup behavior separately. Keep the standalone window on top, remember its position or reset it. |
| 退出组件 | Close the tray and card for this run. Codex and your chat settings are unaffected. |

New installations dock the card and follow Codex by default. The docked card hides during image previews and when the right sidebar is open. Left-click the tray for a temporary standalone view. Click × to return to docking. Closing the last Codex desktop window starts a 12-second grace period. Reopening Codex within it cancels shutdown.

Choose **登录后常驻** to start at Windows sign-in and keep quotas and updates available without Codex. Existing managed sign-in shortcuts migrate automatically. If a desktop change prevents the plugin from loading and the tray is unavailable, run `Update.cmd` from the original checkout.

The standalone card continues reading the selected chat while the card has focus. When another app has focus, the switches are read-only. With multiple Codex windows, bring the intended chat forward first. A switch click rechecks the foreground window, title and local chat identity. Project hooks are checked separately. The card hides or disables switches when it cannot verify the chat.

For a one-off session, run `npm run quota:card -- start --session`. To register sign-in startup from PowerShell, run `.\scripts\card-startup.ps1`. To uninstall, exit participating chats with `/agyoff` and run these commands from the checkout.

```powershell
.\scripts\card-startup.ps1 -Remove
npm run quota:card -- stop
codex plugin remove agy-hooks@codex-agy-local
codex plugin remove agy@codex-agy-local
codex plugin marketplace remove codex-agy-local
```

The desktop helper installs `prompts/agy.md` and `prompts/agyoff.md` under `CODEX_HOME` (default `~/.codex`) and the skill under `~/.agents/skills/agy`. Remove the helper's copies if you no longer use them, then open a new Codex window. The bridge also creates its own agent definitions under `~/.gemini/config/agents/` (`codex-agy-frontdesk` and `codex-agy-native-v1`); remove those definitions if they are no longer needed. If you also want to erase local plugin state, close Codex and the card first, then remove the plugin's `%LOCALAPPDATA%\codex-agy` directory.

## Verify and license

Run `npm test` from the checkout for the automated suite. The verification guide covers desktop fixtures and optional live checks with your own subscriptions. [Verification guide](docs/VERIFICATION.md) · [MIT License](LICENSE)
