# Native SDK initial access

Codex and Claude Code should start with their already authorized effective capabilities. The host enforces the intersection of Work permission, pinned partner configuration, actual resource ownership and runtime sandbox; it does not require a preliminary read-only phase merely because the engine is native.

| Criterion | Acceptance |
| --- | --- |
| NSDK-01 | A new formal Work with effective WRITE acquires the exclusive WRITE lease before the first SDK call. A contested writer waits without starting a READ session. Explicit READ and explicitly read-only partner configurations retain their read boundary. No new grant is created. |
| NSDK-02 | A fresh native WRITE turn starts its original request at generation 1, without a speculative missing-checkpoint check. Codex uses the configured workspace-write sandbox (never an unrestricted sandbox); Claude uses its configured tools and active Work tool fences. A historical suspended continuation still requires its real checkpoint, current generation and lease. |
| NSDK-03 | Codex's actual READ sandbox permits native sandbox-protected read commands; prompt and structured result protocol distinguish those commands from writing. READ does not authorize any mutation or grant a WRITE lease. An actual incompatible write request still fails safely. |
| NSDK-04 | Ordinary conversation follows the selected pinned partner's permitted execution capabilities without a redundant read-only first turn; existing conversation lane policy, explicit read-only configurations and user control remain. |
| NSDK-05 | Verify real native SDK request options, disposable SQLite lease conflict and restart/continuation contracts, cancellation, and actual read-only tool execution. A prompt A/B may use a synthetic file and the existing native CLI's selected model, never production business data or unrestricted execution. |

Existing persisted READ_RUNNING/WRITE_QUEUED continuation owners keep their original identity and generation. New Work does not silently upgrade READ or broaden a partner's own configured capability.
