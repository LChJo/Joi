# Desktop integration with Joi SDK 0.2.0

[CHAT-21 and CHAT-22](21-normal-conversations.md) cover offline loading and durable child execution. See [ADR 0033](adr/0033-conversation-context-sessions.md) and [ADR 0035](adr/0035-sdk-owned-pi-sessions.md) for session ownership.

## Subagents

The SDK supplies the `scout`, `planner`, `reviewer` and `worker` roles. The conversation tool accepts `{ agent, task }` and defaults to `worker` for existing `{ task }` calls. Each child receives the role prompt and the intersection of the parent's effective partner tools with any role-specific tool list. The host pins the model and workspace, persists each call before execution, and exposes status, cancellation and full results through the conversation store.

The SDK's default subagent extension launches a CLI subprocess and supports external role discovery. Desktop sessions use an explicit resource loader and execute children through the same in-process SDK as the parent. This preserves recovery, prevents automatic replay of interrupted effects and avoids launching Electron as a CLI. The standalone `pi-subagents` provider, global registry and result files are unnecessary.

## Public web access

`fetch_content` uses the SDK's WebFetch reader for ordinary public pages. Its evidence is untrusted. A destination or redirect rejected by the reader is terminal. The desktop transport handles query strings, literal IPs, non-default ports, IPv6-only hosts, GitHub README lookup, larger responses and additional text formats under existing public-address checks. `linkedom` and `@mozilla/readability` still support search result parsing and readable HTML. The desktop host owns `web_search` and `get_search_content` pagination.

## Upgrade verification

The [0.2.0 release](https://github.com/LChJo/Joi-pi/releases/tag/joi-sdk-v0.2.0) ships the roles and reader as internal modules. `src/main/infrastructure/pi/joi-sdk-builtins.ts` resolves them relative to the package entry. When upgrading, verify these paths against the released archives and the packaged Electron app. The offline contracts in `tests/contract/joi-sdk-builtins.test.ts` and `tests/contract/pi-runtime-contract.test.ts` check the modules and release pins.
