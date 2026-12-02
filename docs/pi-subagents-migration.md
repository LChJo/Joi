# Pi-subagents integration boundary and migration gates

Status: native protocol verified in an isolated Node process; production native orchestration is not enabled. Acceptance: [CHAT-21 and CHAT-22](21-normal-conversations.md), [ADR 0033](adr/0033-conversation-context-sessions.md), [ADR 0035](adr/0035-sdk-owned-pi-sessions.md).

## Evaluation (2026-12-02)

Joi already bundles `pi-subagents` 0.88.0. The ordinary conversation `subagent` tool is a host adapter, not the upstream extension's executor. The package registry provides a stable external-job interface, but registering a provider alone does not start the native runner, activate completion notifications or implement upstream workflow orchestration.

The upstream [extension API](https://github.com/nicobailon/pi-subagents/blob/main/docs/extension-api.md) supports an external-job provider that starts, polls, retrieves and reattaches an existing host job. It is the suitable integration seam: Joi owns durable admission, permission and execution; the package can own scheduling and result delivery. The currently pinned package has these constraints:

| Route | Assessment |
| --- | --- |
| Native foreground child | `src/runs/shared/child-session.js` creates a separate `ModelRuntime`, creates settings from `getAgentDir()` and uses Pi's built-in tools. Names permitted by a capability ceiling do not replace those tools with Joi's implementations, nor transfer Joi's pinned credentials, usage tracking or workspace enforcement. |
| Native background child | The detached runner additionally owns process lifecycle, configuration and private result files. It must not enter the workspace with an independently authenticated model runtime. |
| Native external-job runner | The runner uses file-based requests serviced by the parent extension. Provider reattachment does not repeat start. The provider contract has no cancellation operation; Joi must retain cancellation and cleanup. The extension reads global agent configuration (`PI_CODING_AGENT_DIR` or home) and registers broad management/workflow tools; simply loading it would bypass the current explicit resource allowlist. |
| Result path | Upstream validates `output` as non-empty trimmed text of at most 1 MiB and supports a file `artifactPath`. Joi's existing private transcript and result body must not be dropped, truncated silently, or exported into uncontrolled package directories. A verified private artifact bridge is needed for oversized responses and complete artifact handoff. |

## Implemented compatibility stage

The external-job provider and capability ceiling are registered against the actual SDK SessionManager identity, rather than a business turn ID. The provider is scoped to one host worker, the pinned workspace and that session, and admits only its supported single-job shape. The compatibility tool resolves the registered provider; lifecycle handles are validated with the package's public API. An interrupted child carries an explicit failure code and a no-replay reason. The provider and ceiling are disposed when the parent settles. Original result text remains available through the compatibility tool. The host still owns the durable child lifecycle and parent completion boundary; no new workflow, agent discovery, external CLI or permissions are activated.

Migration 131 retains child workspace artifact metadata with the original private result body. The adapter validates actual result payloads through `validateExternalJobResult`. Results that exceed the package's inline limit, or contain unsupported NUL characters, are materialized as content-addressed JSON beneath Joi's private result directory; the compatibility tool and scoped status retain the complete original result and references without exposing the private absolute path. Legacy children retain their original body with no inferred artifacts.

## Isolated native execution evidence

`node tests/support/pi-subagents-native-probe.mjs` runs the pinned extension and real SDK using temporary agent configuration, workspace and run storage, synthetic model responses, an explicit external-job agent, and a session capability ceiling. It exercises the package's detached runner, file bridge, result watcher and native completion notification. Observed: one provider start, one result retrieval, one completion notification reaching the model, three synthetic parent requests, zero extension errors. Explicit `session_shutdown` before `dispose()` releases package watchers; plain SDK disposal does not.

The same probe launched with the installed development Electron executable in Node mode and a PATH containing only its directory failed before provider admission: `spawn node.exe ENOENT` (zero starts, zero results). The package's node executable resolver only accepts an executable named Node or searches PATH; external-job agents cannot be combined with its configurable runner launcher. Consequently the production Electron package must provide an independently shipped, trusted Node runtime and native-readable dependency layout, or await a supported upstream embedded-runtime interface. Selecting native orchestration must not silently depend on an arbitrary Node from the user's PATH. The isolated probe is a repeatable contract test, not an installed-app validation.

## Remaining gates for native orchestration

1. Isolate the package extension's settings, agent discovery and artifact store within Joi-owned private state. Use only an explicitly registered external-job worker; do not enable ambient extensions or arbitrary model-facing workflow/management operations.
2. Run the native external-job bridge in a supported Windows Electron process boundary; prove private run isolation, exact session ownership, notification delivery once, native cancellation coordinating with durable host cancellation, and loss/recovery without duplicate child intent. Do not mutate process-wide configuration per concurrent conversation.
3. Connect the implemented private artifact contract to native notification/result retrieval without losing the canonical child result or exposing paths to diagnostics.
4. Validate the real packaged app with synthetic model credentials and a temporary workspace: multiple concurrent parents, permission ceilings, cancellation/interruption, result delivery, no automatic replay and no ambient resource access. Only then replace compatibility tools with the native orchestration surface.

Upgrading the dependency by itself does not establish these gates. The [package listing](https://pi.dev/packages/pi-subagents) reports 0.90.0 at evaluation; the existing pinned version remains unchanged until compatibility and packaging are independently verified.

