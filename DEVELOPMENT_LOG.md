# Release notes

## 0.4.0

Codex Gemini Relay now includes a local installer for AI assistants and human operators. The installer checks prerequisites, reports a machine-readable plan, registers the plugin and verifies the installation. Startup at sign-in is optional. [Release notes](docs/RELEASE-0.4.0.md)

The quota card help and pending reception messages now show the desktop menu paths for loading updated commands and reviewing the three agy hooks.

### Chat workflow

This snapshot introduces a per-chat choice of executor. By default, Antigravity clarifies and reviews each request while Codex executes it. The full-execution switch routes the next task to agy. A one-turn instruction can select agy without changing the default.

Existing reception settings continue to use Codex for execution. Long-running requests resume through the same pending call, and interrupted handoffs check recorded work before retrying. The Windows quota overlay includes reception and execution switches alongside provider reset information.

[Usage](README.md) · [Validation](docs/VERIFICATION.md)
