# Design and acceptance criteria

| Component | Design | Acceptance check |
| --- | --- | --- |
| Kiro | Bind the receiving client to one chat, freeze each turn and expose only the selected material. | Test single-turn delegation, independent review, model changes and receipt recovery. Reject modified actions, replayed tickets and mismatched accounts. |
| Crew | Run a separate text-only Windows job with a local ledger and bounded lifetime. | Compare the CLI receipt to the transcript. Verify cancellation, recovery and lookup after the submitting process exits. |
| Reception | Bind the choice to the project and chat. Use the host hooks to register the current turn. | Opening a chat with a similar title or switching to another project must not inherit the active chat's handoff. |
| First message | Track a Windows or Mac draft by its desktop process, window, client ID and selected root until a concrete local chat appears. | Enable and cancel before sending. A delayed route can bind once. A different window, process, client or known root cannot claim it. |
| Hook review | Ship a separately versioned, self-contained hook package. | A main-only upgrade preserves all three Codex keys and hashes. A new hook build changes the hashes and requires user review. |
| Windows upgrades | Keep the original worker available while allowing a compatible installed patch to take over on the next idle restart. | Hold the same native connections across installs. Read both pages and verify the live worker version via agy_status on each pipe after idle exit. |
| Mac upgrades | Preserve the verified package outside the replaceable cache. Only load a compatible 1.0 patch after requests, native work and reviews are complete. | Read both resources before and after cache removal. Confirm a compatible replacement changes workerVersion and a corrupt one leaves it unchanged. |
| Mac menu bar | Keep account quotas and the updater available without Accessibility access. Gate per-chat writes on a unique verified target. | Build and sign locally. Confirm manual refresh, per-window labels, missing resets, independent and attached modes, and reject stale clicks. |
| Execution | Codex handles the default work order. A per-chat switch or explicit one-turn request selects agy execution. | Run the same fixture in default, full and restored-default modes. Compare the executor, output file and final reply. |
| One-turn routing | agy interprets the current request. Bind each decision to its request and check actual permissions independently. | Verify a fresh assignment, a quoted example, a stale reference, a scoped handoff and return to default execution. Confirm that the reason on the receipt matches the failed stage. |
| Review | agy reviews the work report and applicable tool records. | Requests for additional work continue in the same user turn. Count all final messages. A displayed result never triggers a full replay. Recover a confirmed missing message at most once. |
| Recovery | Retain the pending invocation across host waits. Look for recorded effects after a disconnect. | Interrupted acknowledgement must not cause a completed write to be replayed. |
| Media intake | Track image bytes and hashes per session. Fetch older images on demand, label previews separately and use isolated read-only batches for large sets. | Identify three shuffled images, retain their order across batches and answer a follow-up without sending the originals again. Report missing evidence if a batch fails. |
| Media recovery | Allow a single fresh-session recovery while the input and permissions remain valid and no tool activity has begun. Stop on review, cancellation, denial, possible effects or a second failure. | Count requests, approvals, final messages and physical writes. A repeated submission or review must read the saved receipt. A failed session stays detached. |
| Receipt integrity | Keep formatting repair separate from execution. Retrieve originals only for a matching project, chat and current input. | Block actions and altered text during repair. Compare displayed output, check exact-mode whitespace and copy diagnostics without prompts, paths or identifiers. |
| Quota card | Position the overlay using recognizable foreground desktop controls. | Expanding the right sidebar or an image hides the overlay. Returning to the chat restores it without moving keyboard focus. |

The [verification guide](VERIFICATION.md) gives the corresponding commands. The [runtime boundaries](PHASE-1-2.md) describe what those checks establish.

For macOS, run installer checks, installation, cached MCP startup and updater checks on Apple Silicon and Intel runners. Verify personal subscription reception, quota values and desktop hook approval separately in a signed-in user session.
