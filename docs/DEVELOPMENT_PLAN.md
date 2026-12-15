# Design and acceptance criteria

| Component | Design | Acceptance check |
| --- | --- | --- |
| Reception | Bind the choice to the project and chat. Use the host hooks to register the current turn. | Opening a chat with a similar title or switching to another project must not inherit the active chat's handoff. |
| First message | Track a Windows draft by its desktop process, window, client ID and selected root until a concrete local chat appears. | Enable and cancel before sending. A delayed route can bind once. A different window, process, client or known root cannot claim it. |
| Hook review | Ship a separately versioned, self-contained hook package. | A main-only upgrade preserves all three Codex keys and hashes. A new hook build changes the hashes and requires user review. |
| Windows upgrades | Keep the original worker available while allowing a compatible installed patch to take over on the next idle restart. | Hold the same native connections across installs. Read both pages and verify the live worker version via agy_status on each pipe after idle exit. |
| Execution | Codex handles the default work order. A per-chat switch or explicit one-turn request selects agy execution. | Run the same fixture in default, full and restored-default modes. Compare the executor, output file and final reply. |
| Review | agy reviews the work report and applicable tool records. | Requests for additional work continue in the same user turn. Count all final messages. A displayed result never triggers a full replay. Recover a confirmed missing message at most once. |
| Recovery | Retain the pending invocation across host waits. Look for recorded effects after a disconnect. | Interrupted acknowledgement must not cause a completed write to be replayed. |
| Media limit | Deliver the executor warning as a final error receipt. Detach the failed agy session in its own chat and fetch old images on demand. | Verify one visible failure, a fresh session on the next input and reuse on the third input. A cached failure must never repeat a write. |
| Quota card | Position the overlay using recognizable foreground desktop controls. | Expanding the right sidebar or an image hides the overlay. Returning to the chat restores it without moving keyboard focus. |

The [verification guide](VERIFICATION.md) gives the corresponding commands. The [runtime boundaries](PHASE-1-2.md) describe what those checks establish.

For macOS, run installer checks, installation, cached MCP startup and updater checks on Apple Silicon and Intel runners. Verify personal subscription reception, quota values and desktop hook approval separately in a signed-in user session.
