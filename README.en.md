# Codex Gemini Relay

[简体中文](README.md) · English

**Plan with Gemini in Antigravity CLI. Build with Codex. Review the result in the same chat.** An unofficial Codex Desktop plugin for macOS and Windows, version `0.5.5`.

This project started with a frustration using GPT-6.2 in Codex. The code was useful, but its explanations could be harder to follow than the task itself. With Gemini selected in Antigravity CLI (`agy`), you can talk through the problem in plain language and let Codex get on with the implementation.

```text
You → agy clarifies the request and plans the work
    → Codex executes in the current chat and returns evidence
    → agy checks the result, asks for fixes if needed, and replies to you
```

For example, send `/agy Read the sample CSV in this folder and summarize hours by project.` Codex can read the file with the tools available in your chat. The report goes back to agy for review. You can also switch a chat to full execution, where agy does the work and reviews it.

## Install

**Automatic reception requires three enabled and trusted agy hooks.** Open **File → New Window**, then **Settings → Hooks**. Review and enable all three entries. In the target chat, ask the assistant to check all three hooks, send `/agy`, then send a plain message to verify reception.

### 🤖 Install with AI

Copy this into Codex or your preferred coding assistant:

> Install Codex Gemini Relay 0.5.5 on this account. Use the local checkout if provided, otherwise clone https://github.com/gooderno1/codex-gemini-relay. Follow docs/AI_INSTALL.md, run the checks, install and verify, then report the component installation, actual hook status and any desktop steps I need to finish.

The [AI installation guide](docs/AI_INSTALL.md) documents machine-readable results and recovery steps. See the [0.5.5 release notes](docs/RELEASE-0.5.5.md).

### From macOS Terminal or Windows PowerShell

Use Git, Node.js with built-in SQLite (22.x from 22.13, or 23.4 and later), Codex Desktop and the Codex and Antigravity CLIs. We recommend Node.js 24 LTS. Sign in to both personal subscriptions, select Gemini in agy for this workflow, and leave Antigravity overage credits off. Installation and updates work without npm. The plugin uses the CLI's model selection. The desktop controls and agent instructions currently use Chinese.

From the checkout, run `node scripts/install.mjs --check`, then `node scripts/install.mjs`. After a successful install, continue at step 2. To install manually, start at step 1.

1. Open a terminal in the checkout and run:

   ```powershell
   codex plugin marketplace add .
   codex plugin add agy@codex-agy-local --json
   node scripts/install-desktop-skill.mjs
   ```

2. In Codex, open **File → New Window** and select your chat. In **Settings → Hooks**, review the three agy hooks for registering the message, checking handoff and tool order, and checking the final reply. Automatic routing of ordinary messages needs all three. You can try an explicit `/agy <task>` first.
3. Type `/agy`, select `prompts:agy` if the picker appears, append your task, and send. The installation ID stays `agy@codex-agy-local`.

### On a Mac

Codex Desktop and the terminal both need a supported Node on PATH. If the terminal install succeeds but the desktop reports a missing `node`, quit Codex completely and launch `/Applications/Codex.app/Contents/MacOS/Codex` from the same terminal. Recheck the hooks in the project.

Use `/agy` and `/agyoff` in the chat. Ask for the agy and Codex quotas there, or run `npm run quota:panel` and open the printed local URL. Press Ctrl+C to close the panel. The floating card, its switches and sign-in startup are Windows features. Codex handles file operations in restricted Mac chats. When explicitly asked to execute a task itself in a restricted chat, agy has access only to the supplied chat context.

Run `npm run update:agy` to update. To uninstall, send `/agyoff` and run the two Codex plugin removal commands below. Chat state is stored at `~/.local/state/codex-agy/state.sqlite`.

## Update an existing installation

If the 0.4.4 updater reported “Use Node.js 24+ with node:sqlite”, select **重新检查** and install 0.5.2 or later. You can retry from the same checkout even if the previous update downloaded the source. If Node is too old or SQLite is unavailable, install Node.js 24 LTS with built-in SQLite and run `Update.cmd` in the original installation folder.

**On Windows, click 更新 (Update) in the top-right corner of the quota card.** Compare the installed and latest stable versions, then select 安装 (Install) for the displayed version. The window reports the installation result and hook readiness. Open **File → New Window** in Codex to load the update. You can also double-click `Update.cmd` in the original installation folder or ask Codex to update the plugin.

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
| **本聊天由 agy 接待** on the quota card | Toggle reception for the selected chat. Use the slash command when the card cannot distinguish two chat titles. |
| **agy 全量执行** | Let agy execute and verify tasks from the next turn. Turn it off to restore Codex as executor. You can also explicitly request agy execution for one task. |
| **?** and the Hooks row | Toggle instructions. Select the row to see pending steps or refresh the check. Closing the instructions checks again. |

The card waits for a project before checking hooks. When the project is known but the chat is ambiguous, it reports project hooks and hides the switches. Only a failed check shows unverified hooks. A saved reception choice can be pending while hooks still require attention.

## Data and permissions

Enabling reception sends the task, available history of **this chat** (including earlier messages), and supported original images to your signed-in Antigravity session. The bridge also reads applicable project instructions and supported tool records. During review, agy receives results and relevant tool evidence. Use a fresh chat if you want to limit the history you share. The plugin runs on your PC; both providers still process the requests made through their services.

On Windows, the local registry stores chat mode, session mappings and replies in `%LOCALAPPDATA%\codex-agy\state.sqlite`. Exiting reception stops future automatic handoffs. Existing records remain on disk. Each task uses the active chat's permissions and approval decisions. In restricted Windows sessions, agy's scoped file interface handles one UTF-8 file of up to 256 KiB per operation. Read-only sessions allow reads.

## Windows quota card, startup and removal

Run `npm run quota:card -- start --session` to show the card for this login. It follows the foreground Codex window and hides while the right sidebar or image viewer is open. Layout detection depends on Windows UI Automation and recognizable desktop controls. Codex UI changes or a different UI language can affect detection.

For optional sign-in startup, run `.\scripts\card-startup.ps1`. To uninstall, exit participating chats with `/agyoff` and run the following from the checkout:

```powershell
.\scripts\card-startup.ps1 -Remove
npm run quota:card -- stop
codex plugin remove agy@codex-agy-local
codex plugin marketplace remove codex-agy-local
```

The desktop helper installs `prompts/agy.md` and `prompts/agyoff.md` under `CODEX_HOME` (default `~/.codex`) and the skill under `~/.agents/skills/agy`. Remove the helper's copies if you no longer use them, then open a new Codex window. The bridge also creates its own agent definitions under `~/.gemini/config/agents/` (`codex-agy-frontdesk` and `codex-agy-native-v1`); remove those definitions if they are no longer needed. If you also want to erase local plugin state, close Codex and the card first, then remove the plugin's `%LOCALAPPDATA%\codex-agy` directory.

## Verify and license

Run `npm test` from the checkout for the automated suite. The verification guide covers desktop fixtures and optional live checks with your own subscriptions. [Verification guide](docs/VERIFICATION.md) · [MIT License](LICENSE)
