# Installing Codex Gemini Relay with an AI assistant

[简体中文](AI_INSTALL.zh-CN.md) · English

Use this procedure when the user wants to install version **1.1.3** into their current macOS or Windows account. The checkout contains the entire installer. It uses Node.js built-ins, the installed Codex CLI and the user's existing subscriptions.

For Kiro, check `relay_status` with `refresh:true`. Confirm `hooks.kiroReady`, the selected account login and model list separately. Only claim continuous reception after a plain test message produces a Kiro receipt. Kiro and agy are optional individually. Crew requires Windows and Kiro CLI.

## Answering “Can I use it now?”

Call `agy_status` with `{"refresh":true}` in the target chat. If the tool is unavailable, run Node with the checkout’s absolute path to `scripts/install.mjs` and arguments `--check-hooks --json` from the target project. Read `hooks.status` and the individual checks.

- For `action_required`, identify missing, disabled or unreviewed hooks and give the desktop steps below.
- For `unknown` or `not_checked`, report automatic reception as unverified. Installer `ok` covers the command only.
- For `ready`, report that all three hooks are enabled and trusted. Send `/agy` in the target chat and follow with an ordinary message. Confirm end-to-end reception once agy replies.

## Get the checkout

If the user provided a local review copy, work there. Otherwise clone the project from its published repository and change into it:

```powershell
git clone https://github.com/gooderno1/codex-gemini-relay.git
cd codex-gemini-relay
```

Check that `package.json` names `codex-gemini-relay` at version `1.1.3`. Review `scripts/install.mjs` before running it. Keep the checkout at its final path because it serves as the local marketplace source.

## Inspect and apply

Run each command separately from the checkout. Parse the single JSON object on stdout. Node may print diagnostics to stderr.

```powershell
node scripts/install.mjs --check --json
node scripts/install.mjs --dry-run --json
node scripts/install.mjs --json
node scripts/install.mjs --check --json
```

- **Check** reads prerequisites, subscription configuration, local Codex configuration/cache and the desktop entry files. A missing component that the installer can create is reported as `missing` or `needed`. The check does not authenticate either provider or make a model request.
- **Dry run** reports the steps that would change the installation. Both preview modes avoid invoking the Codex CLI, which can create temporary state even when listing plugins.
- **Install** confirms the marketplace with the CLI, registers the checkout if needed, installs `agy@codex-agy-local` and the separately versioned `agy-hooks@codex-agy-local`, and installs the desktop entries. An up-to-date companion stays in place. A disabled companion stays disabled. The `verify-install` step checks the registered versions, cached entry points, Windows native service and desktop commands.
- **Post-check** should show `ready` for marketplace, main plugin, hook companion and desktop entries. Report the installation verification result and manual steps separately. A passing file check cannot verify desktop hook trust, sign-in, quota availability or an actual model response.
- On Windows the installer stages the bundled x64 runtime and generates local absolute paths for the installed plugin version. Check that `native-entry` is `ready`. If configuration fails, preserve custom manifests and host locks. Keep machine-specific paths out of source control.

### Mac board and background service

- Expect `version` to be `1.1.3` and `hookVersion` to be `1.1.0`. An existing 1.1.0 companion and its approvals stay in place when the main plugin is updated. Check the three hook states in the target project and ask the user to review only pending entries.
- The native board requires macOS 13 or later with Apple Command Line Tools or Xcode. The installer builds the app and a versioned file helper before replacing the managed app. The MCP service uses Node. The `configure-mac-worker` step preserves resources for open connections across upgrades.
- Look for `mac-board` set to `ready` in the post-check. The next desktop plugin load starts the board. Use `node scripts/install-mac.mjs status` to compare the installed `version`, running `loadedVersion`, `running` and `login`. Use `start` to open an existing board, `restart` to load an upgrade or `stop` to pause automatic launch for this host session. Keep the original checkout.
- Quotas and updates work without Accessibility permission. For chat recognition and docking, the user can enable Codex Gemini Relay in macOS Accessibility settings. Switches require a single foreground Codex window and a unique match to a local chat or draft. With multiple windows or uncertain identity, use `/agy` or `/agyoff` in the target chat.
- To check docking, keep the Sources, Changes or Outputs card visible on the right side of the chat. The board aligns with the card and leaves a 12-point gap below it. Narrow spaces use a compact layout. With the board docked, open settings, updates and help in turn. Each page should stay below the card. Return to the home page and check that its height fits the content. If there is no safe space, right-click the menu bar icon to check the reason. Enlarge the window, close any obstructing preview or choose a standalone window.

### Other installation options

On Windows, preserve runtime snapshots needed by open connections. A `SCAN_UNAVAILABLE` warning means that the installer could not check for legacy pipes. If `Transport closed` persists, let other work finish, restart Codex and check status in the original chat. Do not resubmit work automatically.

The JSON fields are `version`, `hookVersion`, `mode`, `ok`, `steps`, `hooks` and `manualSteps`. Each step contains `id`, `status`, `code` and `remedy`. Check `hook-plugin` separately from `plugin`. The two versions can differ. An exit code of 1 or `ok: false` means stop and inspect the failed or blocked step. A successful check with `needed` means that installation can proceed. A successful install has completed the selected actions.

Only add `--with-startup` when the user requests a quota card at Windows or macOS sign-in. Use `--skip-verify` if the user elects to skip the post-install checks, and report the skipped verification. Run the full developer suite separately with `npm test`.

## Updating an installation

If 1.1.0 failed at `verify-tests`, check again and upgrade to 1.1.1 or later. The old dialog can still show the previous version. Keep the checkout, PowerShell policy and hook approvals intact.

Find the `root` for `codex-agy-local` in `codex plugin marketplace list --json`. Run `node scripts/update.mjs --check --json` there for the installed and latest stable versions. For an update request, run `node scripts/update.mjs --json`. For the first update from 0.4.0, follow the [bootstrap instructions](../README.en.md#update-an-existing-installation).

Report the previous and installed versions, hook status and any card notice. Ask the user to open a new Codex window to load the update. An `ahead` result preserves the newer installed version. On `error`, use the returned message to resolve the issue before retrying.

## Recovery

If an older updater requires Node 24, recheck and install 0.5.2 or later. For `NODE_SQLITE_REQUIRED`, run `node -p "process.version + ' ' + process.execPath"` in a fresh terminal. The card may still use a different runtime. Use Node with built-in SQLite (22.x from 22.13, or 23.4 or later). If necessary, install Node.js 24 LTS and run `node scripts/update.mjs` from the original installation folder. Windows users can also run `Update.cmd`.

| Result | Next action |
| --- | --- |
| `MAC_BOARD_UNAVAILABLE` | A first install may proceed with a warning. Report that the native board is unavailable. Upgrading an existing board that needs recompilation or requesting login startup blocks installation. Check the OS and, if needed, have the user complete `xcode-select --install` before retrying. Use `node scripts/quota-panel.mjs` for web access. |
| `MAC_BUILD_FAILED` or `MAC_BOARD_CONFLICT` | For compiler diagnostics, run `node scripts/install-mac.mjs install` in the original checkout. For a conflict, preserve the existing app, configuration or login item and identify the conflict. |
| Missing tool, unsupported platform or Node/SQLite prerequisite | Identify the prerequisite to the user. After it is available to this shell, repeat the check. |
| `SUBSCRIPTION_CONFIG` | Ask the user to review their Antigravity provider and overage settings or remove metered credentials from the installer environment. Keep credentials out of messages and logs. |
| `MARKETPLACE_CONFLICT` or `PLUGIN_DISABLED` | Show the conflict or disabled state. Leave the existing installation in place until the user chooses how to proceed. |
| `DESKTOP_CONFLICT` | Preserve customized prompt and skill files. Compare them locally with the checkout and ask how the user wants to handle the difference. |
| `REGISTRY_UNREADABLE` or `STEP_FAILED` | Use the step ID to inspect the local CLI status or run the corresponding manual command for diagnostics. If a host lock is busy, wait until the operation finishes. Once resolved, repeat the check and installation; completed components are recognized on retry. |

## Desktop steps for the user

1. Open **File → New Window** in Codex Desktop and select the chat. A new window loads the slash prompts.
2. When Codex requests review, go to **Settings → Hooks** and review the hooks under **agy 接待 Hooks** for message registration, tool order and final reply. A first install or a change from an older hook companion to 1.1.0 requires review. Skip this step when all three are ready. Hook approval belongs to the user. The installer never edits hook trust, removes locks, enables billing, or starts a model session.

After review, send `/agy` in a disposable chat and verify reception with an ordinary follow-up. Test the [Mac board](../README.en.md#mac-menu-bar-and-quota-board) separately. [English guide](../README.en.md) · [中文说明](../README.md)
