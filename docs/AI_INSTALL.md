# Installing Codex Gemini Relay with an AI assistant

[简体中文](AI_INSTALL.zh-CN.md) · English

Use this procedure when the user wants to install version **0.4.0** into their current Windows account. The checkout contains the entire installer. It uses Node.js built-ins, the installed Codex CLI and the user's existing subscriptions.

## Get the checkout

If the user provided a local review copy, work there. Otherwise clone the project from its published repository and change into it:

```powershell
git clone https://github.com/gooderno1/codex-gemini-relay.git
cd codex-gemini-relay
```

Check `package.json` for the expected name and version. Review `scripts/install.mjs` before running it. Keep the checkout at its final path because it serves as the local marketplace source.

## Inspect and apply

Run each command separately from the checkout. Parse the single JSON object on stdout. Node may print diagnostics to stderr.

```powershell
node scripts/install.mjs --check --json
node scripts/install.mjs --dry-run --json
node scripts/install.mjs --json
node scripts/install.mjs --check --json
```

- **Check** reads prerequisites, subscription configuration, local Codex configuration/cache and the four desktop entry files. A missing component that the installer can create is reported as `missing` or `needed`. The check does not authenticate either provider or make a model request.
- **Dry run** reports the steps that would change the installation. Both preview modes avoid invoking the Codex CLI, which can create temporary state even when listing plugins.
- **Install** confirms the marketplace with the CLI, registers the checkout if needed, installs `agy@codex-agy-local`, and installs the desktop entries. It then runs the project's `npm test` suite. An up-to-date installation skips the copy and registration steps.
- **Post-check** should show `ready` for marketplace, plugin and desktop entries. Report the test result and manual steps separately. A passing file check cannot verify desktop hook trust, sign-in, quota availability or an actual model response.

The JSON fields are `version`, `mode`, `ok`, `steps` and `manualSteps`. Each step contains `id`, `status`, `code` and `remedy`. An exit code of 1 or `ok: false` means stop and inspect the failed or blocked step. A successful check with `needed` means that installation can proceed. A successful install has completed the selected actions.

Only add `--with-startup` when the user requests a quota card at Windows sign-in. Use `--skip-verify` if the user elects to skip the test suite, and report the skipped verification.

## Recovery

| Result | Next action |
| --- | --- |
| Missing tool, Windows or Node/SQLite prerequisite | Identify the prerequisite to the user. After it is available to this shell, repeat the check. |
| `SUBSCRIPTION_CONFIG` | Ask the user to review their Antigravity provider and overage settings or remove metered credentials from the installer environment. Keep credentials out of messages and logs. |
| `MARKETPLACE_CONFLICT` or `PLUGIN_DISABLED` | Show the conflict or disabled state. Leave the existing installation in place until the user chooses how to proceed. |
| `DESKTOP_CONFLICT` | Preserve customized prompt and skill files. Compare them locally with the checkout and ask how the user wants to handle the difference. |
| `REGISTRY_UNREADABLE` or `STEP_FAILED` | Use the step ID to inspect the local CLI status or run the corresponding manual command for diagnostics. If a host lock is busy, wait until the operation finishes. Once resolved, repeat the check and installation; completed components are recognized on retry. |

## Desktop steps for the user

1. Open **File → New Window** in Codex Desktop and select the chat. A new window loads the slash prompts.
2. Go to **Settings → Hooks** and review the agy hooks for message registration, tool order, and final reply. Hook approval belongs to the user. The installer never edits hook trust, removes locks, enables billing, or starts a model session.

After the review, send `/agy` in a disposable chat to try reception. [English guide](../README.en.md) · [中文说明](../README.md)
