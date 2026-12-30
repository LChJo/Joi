<img src="resources/branding/icon.svg" width="80" alt="Joi icon" />

# joi

**English** · [简体中文](README.zh-CN.md) · [Download desktop v0.2.3](https://github.com/LChJo/Joi/releases/tag/v0.2.3) · [Android app](apps/joi_mobile/README.md)

[![CI](https://github.com/LChJo/Joi/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/LChJo/Joi/actions/workflows/ci.yml)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE)

**Joi coordinates a team of AI agents on your computer.** Ask Joi a question or hand a project to a group. Each group keeps its own reference material, workspace and task history. Open a task again to pick up where you left off.

Suppose you have three interviews and a newsletter due Friday. Mo drafts the story while Hui designs the cover. Bo can schedule the issue once both are ready. The **Goal** panel shows who’s working and which steps depend on others.

![Studio Weekly group chat with parallel writing and design assignments and the publishing plan on the right](docs/assets/readme/en/group.png)

[Quick start](#quick-start) · [Screenshots](#screenshots) · [Features](#features) · [Architecture](#architecture) · [Configuration](#configuration) · [Development](#development) · [Documentation](#documentation) · [FAQ](#faq-and-troubleshooting)

## Quick start

1. Get the Windows x64 `.exe` or Apple silicon `.dmg` from [GitHub Releases](https://github.com/LChJo/Joi/releases/latest). See [Project status](#project-status) for signing details.
2. Set an administrator password of at least six characters. You can explore the app before connecting a model. To run a task, add a provider under **All features → Model connections**.
3. Describe the task on the home screen. Let Joi choose a group, select one yourself or use **New group** to pick one of [12 preset teams](src/shared/starter-scenes.ts) for work such as editing, code review or research.

For a first project, attach three interview transcripts and try this request.

> Write a story about working with AI for Friday’s newsletter. Include one direct quote from each interview. Show me the outline and a cover sketch first.

Developers can [run Joi from source](#run-from-source). To follow along on a phone, start the desktop app and [pair an Android device](#continue-on-android).

## Screenshots

These screens show the v0.2.3 desktop interface and its Flutter companion app. The groups, mail and poll results use sample data.

### Go from a conversation to a task

Once Reader Research returns the poll results, ask Joi to plan the next issue around the winning topic. Select **Open group** on the assignment to jump to that task. The **Activity** panel collects questions that need your input, work in progress and recent results.

![Joi home showing a reader poll, the assignment to Studio Weekly and tasks grouped by status](docs/assets/readme/en/home.png)

### Keep one-time requests separate

The newsletter and its signup page have separate tabs and drafts in the same group. Open **Requirements** to see the original brief, additions, revisions and lessons. Use **Make one-time** for a request like “Show me the cover sketch first.” Put the style guide for every issue in **Group info** as a note or a UTF-8 text file.

![The Requirements panel shows a revised deadline and a one-time request to review a sketch](docs/assets/readme/en/requirements.png)

### Ask another group by mail

Mention another group with `@` to send mail. Here, the editors ask when the newsletter goes out. The reply returns to the original conversation. If a letter creates a task, select **View task** to follow it. You can hide the task and reopen it from the letter later.

![A reply confirming the publication time and the linked mail task in the desktop mailbox](docs/assets/readme/en/mail.png)

### Read and export the full text

Home shows a preview of long answers. Open an answer or a group report to copy the full text or save it as Markdown, PDF or PNG. Reports export the version you select. Mail exports include the body of one letter. Save attachments separately. In a browser, you can copy the full text. Use the desktop or Android app for file exports.

![The reader poll report with the conclusion, delivered CSV file, contributor and export options](docs/assets/readme/en/report.png)

### Continue on Android

Open **Device connections** on the desktop and scan the pairing QR code with the [Android app](apps/joi_mobile/README.md). Keep Joi running on your computer to answer questions, switch tasks and exchange mail on your phone. Long-press to select text across paragraphs. You can export text you’ve already loaded while offline.

| Joi home | Group assignments | Combined inbox |
| --- | --- | --- |
| ![Reader poll and assignment on Android](docs/assets/readme/en/android-home.png) | ![Writing progress and the cover result on Android](docs/assets/readme/en/android-group.png) | ![Group mail and a Feishu message on Android](docs/assets/readme/en/android-mail.png) |

## Features

| What you want to do | How it works |
| --- | --- |
| Run tasks in parallel | Choose **Continue** or **New task** in a group. Mention an agent with `@` to add instructions. Open a progress card to inspect the conversation, tools and results. |
| Find delivered files | Review files in the report. The desktop app can also open accessible files and folders in the workspace from paths in messages. Web and Android show file details. |
| Schedule recurring work | Choose a group and a schedule. Start a new task each time or continue an existing task after it finishes. |
| Coordinate across groups | Group mail supports drafts, attachments, replies and archiving. [Remote writing](#remote-writing) accepts letters from the web, HTTP clients and Feishu. |
| Choose models and skills | Connect multiple providers, including OpenAI-compatible and Anthropic-compatible endpoints. Enable local skills individually in settings. |
| Track usage | Explore recorded token usage by date, hour, model and workbench to identify expensive tasks. |
| Connect other devices | Use a browser on a trusted LAN or deploy the [browser relay](docs/11-browser-remote-relay-deployment.md). Android tries a direct iroh connection first and falls back to a relay. Each client remembers its own language preference. |

## Architecture

A single global **joi** orchestrator plans with **Pi**. Each group has a Workbench with its own context and work history. Joi delegates work items (`Work`) to local agents or A2A agents on the LAN. Each item declares its dependencies and access level (`READ`, `WRITE` or `NONE`). Results (`WorkResult`) stay with the workbench.

### Why joi

A project can span days, with pauses for feedback, changes of direction and approvals. Joi handles messages, scheduled wakeups and recovery requests as events. The runtime persists identity, memory, events and task progress in local SQLite so work can resume after a restart or the end of a model session.

### How agents and workbenches learn

Agents use accepted results to improve how they handle similar assignments. Workbenches retain preferences and feedback for future tasks. On workbenches that participate in [strategy evolution](docs/adr/0020-bounded-strategy-evolution.md), candidate methods go through independent evaluation and a limited trial. Existing goals keep the method they started with.

![Agents and workbenches learn from the same record of accepted results](docs/assets/dual-evolution.svg)

### Runtime layers

![joi architecture overview](docs/assets/architecture.svg)

The Electron desktop app hosts the runtime. The React renderer calls the business API over `/api/v1`.

[AGENTS.md](AGENTS.md) defines each layer’s responsibilities. The [architecture check](scripts/architecture-boundaries.mjs) enforces dependency boundaries.

| Layer | Responsibility | Examples |
| --- | --- | --- |
| `src/main/domain/` | Pure TypeScript domain models; no Electron, Node runtime APIs, SQLite, HTTP, filesystem or A2A SDK. | `domain/work`, `domain/workbench`, `domain/partners`, `domain/statistics` |
| `src/main/application/` | Orchestrates ports and domain behavior; no transport, SQL, Electron lifecycle or credential storage. | `application/joi`, `application/partners`, `application/actors`, `application/ports` |
| `src/main/infrastructure/` | Implements ports: Pi, SQLite, `safeStorage`, A2A, iroh, artifacts. | `infrastructure/pi`, `infrastructure/persistence`, `infrastructure/remote` |
| `src/main/interfaces/` | Maps the HTTP `/api/v1` API to application services and shared DTOs. | `interfaces/http/routes/` |
| `src/main/composition/` | Composition root and desktop runtime workers. | `composition/runtime-host.ts`, `runtime-worker.ts` |
| `src/renderer/` | React UI using only shared DTOs and `/api/v1`. | `Console.tsx`, `ChatTimeline.tsx`, `TaskRequirements.tsx` |

### Storage and scheduling

- The [database module](src/main/infrastructure/persistence/runtime-database.ts) uses Node’s built-in `node:sqlite` and applies [SQL migrations](resources/migrations/) in version order.
- The hub serves `/api/v1` on loopback by default. The renderer polls for state changes.
- One root tick drives the [actor tree](src/main/application/actors/actor-tree.ts). See [ADR 0009](docs/adr/0009-actor-tree-single-root-tick.md).
- External side effects go through an outbox with stable idempotency identifiers (see [`AGENTS.md`](AGENTS.md), "Development discipline").

### Runtime defaults

| Item | Default |
| --- | ---: |
| LAN web port | `43130` |
| Main wake concurrency | `1` |
| Collaborator concurrency | `4` |
| Per-endpoint concurrency | `2` |
| Daily autonomous wakeups | `24` |
| Daily A2A calls | `100` |
| Idle-exploration threshold | `120` minutes |
| Daily idle-exploration cap | `3` |
| Quiet hours | `23:00–07:00` |

User messages, user authorization and system recovery do not consume the autonomous-wake budget but still count against concurrency and total call budgets.

---

## Configuration

### Environment variables

Joi reads environment variables at startup and stores in-app settings in SQLite. It does not load a `.env` file.

| Variable | Purpose | Default | Source |
| --- | --- | --- | --- |
| `JOI_TEST` | Test mode: isolated `userData`, skip the single-instance lock, random loopback port. | unset (treated as `0`) | `src/main/index.ts` |
| `VITE_DEV_SERVER_URL` | Load the Vite dev server instead of the embedded UI. | unset | `src/main/index.ts` |
| `JOI_ANTIGRAVITY_OAUTH_CLIENT_ID` | Google desktop OAuth client ID for Antigravity sign-in and token refresh. | unset | `src/main/infrastructure/pi/pi-antigravity-authorization.ts` |
| `JOI_ANTIGRAVITY_OAUTH_CLIENT_SECRET` | Matching Google desktop OAuth client secret. Set both values in the Electron process environment before startup. | unset | `src/main/infrastructure/pi/pi-antigravity-authorization.ts` |
| `JOI_RELAY_HOST_TOKEN` | Browser relay host token. | `""` | `src/relay/index.ts` |
| `JOI_RELAY_BIND_ADDRESS` | Browser relay bind address. | `127.0.0.1` | `src/relay/index.ts` |
| `JOI_RELAY_PORT` | Browser relay port. | `8787` | `src/relay/index.ts` |
| `JOI_RELAY_STATIC_DIRECTORY` | Browser relay static directory. | `dist/renderer` | `src/relay/index.ts` |
| `JOI_PARTNER_ENV_PASSTHROUGH` | Comma-separated sensitive environment variable names allowed to reach partner shell commands. | `""` | `src/main/infrastructure/pi/pi-coding-tool-factory.ts` |
| `JOI_AGENTS_SKILLS_DIR` | Override the `~/.agents/skills` scan directory. | unset | `src/main/infrastructure/pi/pi-sdk-skill-catalog.ts` |
| `JOI_CLAUDE_SKILLS_DIR` | Override the `~/.claude/skills` scan directory. | unset | `src/main/infrastructure/pi/pi-sdk-skill-catalog.ts` |
| `JOI_CODEX_SKILLS_DIR` | Override the `~/.codex/skills` scan directory. | unset | `src/main/infrastructure/pi/pi-sdk-skill-catalog.ts` |
| `JOI_NATIVE_WRITE_TESTS` | Enable the native write-tool test. | unset (skipped) | `tests/native/local-workspace-write.test.ts` |
| `JOI_NATIVE_TOOL_SMOKE` | Enable the Codex native write-tool smoke test. | unset (skipped) | `tests/native/local-workspace-write.test.ts` |
| `JOI_RELAY_SMOKE_URL` | External acceptance target for the deployed relay (Rust test). | unset (`#[ignore]`) | `native/joi-remote/tests/deployed_relay.rs` |
| `CARGO`, `ANDROID_HOME`, `ANDROID_NDK_HOME` | Locate native build toolchains. | auto-detected | `scripts/build-native-remote.mjs` |
| `CSC_IDENTITY_AUTO_DISCOVERY` | Set to `false` in CI to disable code-signing auto-discovery. | unset | `.github/workflows/ci.yml` |

### Ports

| Port | Purpose | Source |
| --- | --- | --- |
| `43130` | Loopback API/UI port (random ephemeral port when `JOI_TEST=1`). | `src/main/composition/runtime-host.ts` |
| `43715` | Vite dev server, `127.0.0.1`, `strictPort: true`. | `vite.config.ts` |
| `8787` | Browser remote relay default. | `src/relay/index.ts` |
| `43130` | Default LAN web port; only RFC1918 addresses can be selected. | `src/main/infrastructure/operations/system-settings-service.ts`, `src/main/interfaces/http/runtime-listeners.ts` |

### In-app settings

Settings live in SQLite (`src/shared/system-settings.ts`):

- `uiLocale` — `system` / `en` / `zh-CN`.
- LAN listener — enabled flag, chosen RFC1918 address, port and risk acknowledgement.
- `launchAtLogin`.
- `joiSkills` — selected local skill names.
- Model sources, workbench bindings, personas, routines and budgets.

### Remote writing

Open **Settings → Device connections → Remote writing** on the desktop. Create a separate key for each audience and save it when it appears. Append `/write` to the existing HTTPS address and share the key separately. Creating a key leaves network settings unchanged.

**Only share keys with people you trust.** A key holder can write to Joi or a group, retrieve replies by receipt and authorize a Feishu bot for a chosen recipient. Group tasks can use the receiving group’s history, workspace and tools under its usual approval rules. Each key has its own list of letters.

The writing page shows the last 100 accepted letters per key. Mailboxes check for work every 33 seconds. A Feishu forward and accompanying note can arrive as one letter when they meet the pairing rules. See the [web, HTTP, webhook and Feishu guide](design/ui-redesign/remote-write.md).

---

## Project structure

```text
joi/
├── .agent/            # Agent-facing command index (dev / verify / i18n / package / clean)
├── .github/workflows/ # CI "quality": windows-latest + macos-latest
├── apps/
│   └── joi_mobile/    # Flutter Android limited remote client
├── docs/              # Product, architecture, protocol and acceptance docs + adr/ + design/
├── native/
│   └── joi-remote/    # Rust iroh remote transport crate
├── public/            # Static favicon
├── resources/
│   ├── branding/      # App icon source (icon.svg / icon.png)
│   ├── fonts/         # Offline export font NotoSansSC.ttf (OFL)
│   ├── licenses/      # Third-party license texts
│   ├── locales/       # Single i18n source: en/ and zh-CN/
│   └── migrations/    # SQLite migrations and README
├── scripts/           # Build, package, i18n and boundary-audit scripts
├── src/
│   ├── main/          # Electron main process: domain / application / infrastructure / interfaces / composition
│   ├── preload/       # Narrow desktop bridge (index.cts)
│   ├── relay/         # Browser remote relay
│   ├── renderer/      # React isomorphic UI (desktop + LAN + remote web)
│   └── shared/        # Cross-layer DTOs and i18n
├── tests/             # unit / integration / contract / renderer / architecture / native / relay / e2e
├── AGENTS.md          # Repository guide: source of truth, boundaries, validation scope
├── package.json       # Scripts, dependencies, engines, electron-builder config
└── tsconfig*.json / vite.config.ts / vitest.config.ts / playwright.config.ts
```

---

## Tech stack

| Layer | Technology | Version | Source |
| --- | --- | --- | --- |
| Language | TypeScript | `6.0.3` | `package.json#devDependencies` |
| Desktop shell | Electron | `43.1.1` | `package.json#devDependencies` |
| UI | React + react-dom | `19.2.7` | `package.json#dependencies` |
| Bundler | Vite + `@vitejs/plugin-react` | `8.1.4` / `6.0.3` | `package.json`, `vite.config.ts` |
| UI components | `@radix-ui/themes` | `3.3.0` | `package.json#dependencies` |
| Persistence | Node `node:sqlite` (`DatabaseSync`) | built-in | `src/main/infrastructure/persistence/runtime-database.ts` |
| HTTP | Node `node:http` + `/api/v1` (desktop state polling, see [ADR 0009](docs/adr/0009-actor-tree-single-root-tick.md)) | built-in | `src/main/interfaces/http/` |
| Relay WebSocket | `ws` | `^8.18.3` | `package.json#dependencies` |
| Reasoning base | `@joi-pi/pi-agent-core`, `@joi-pi/pi-ai`, `@joi-pi/pi-coding-agent` | [0.2.0](https://github.com/LChJo/Joi-pi/releases/tag/joi-sdk-v0.2.0) | `package.json#dependencies` |
| A2A client | `@a2a-js/sdk` | `0.3.14` | `package.json#dependencies` |
| Partner engines | `@anthropic-ai/claude-agent-sdk`, `@openai/codex-sdk` | `0.3.251` / `0.151.0` | `package.json#dependencies` |
| Native transport | Rust crate `joi-remote`, `iroh` | `=1.0.2` | `native/joi-remote/Cargo.toml` |
| Mobile client | Flutter / Dart (`joi_mobile`) | Dart `^3.11.5` | `apps/joi_mobile/pubspec.yaml` |
| Testing | Vitest + `@vitest/coverage-v8`, Playwright | `4.1.10`, `1.61.1` | `package.json`, `vitest.config.ts` |

---

## Development

### Run from source

Use a graphical desktop, Node.js `>=24.12.0 <25` and npm `>=11.0.0`. See [package.json](package.json) and [.npmrc](.npmrc) for version checks.

```bash
git clone https://github.com/LChJo/Joi.git
cd Joi
npm ci
npm run dev
```

`npm start` also starts the development environment. Vite listens on `127.0.0.1:43715` and proxies `/api` to `127.0.0.1:43130` by default. Use `npm run app:run` to build and launch the production app locally. This requires Rust and Cargo. Android builds also need the Flutter SDK and Android NDK.

### Change-scoped validation

Choose validation from the actual diff and affected callers using [`AGENTS.md`](AGENTS.md) and the [validation scope matrix](.agent/commands/verify.md). Local code changes start with relevant test files, TypeScript checking and linting of changed code. Documentation changes need diff, link and command review. For example:

```bash
npx vitest run tests/renderer/automation-panel.test.tsx
npm run typecheck
npx eslint src/renderer/AutomationPanel.tsx tests/renderer/automation-panel.test.tsx --max-warnings 0
```

Add integration, contract, Electron/native tests, coverage, builds or package verification when the affected boundary requires them. Reserve `npm run check` for full validation. CI and release checks run separately.

### Scripts

All commands are defined in `package.json#scripts`.

| Command | Description |
| --- | --- |
| `npm run dev` / `npm start` | Development: build main process, start Vite, watch TypeScript, launch Electron. |
| `npm run app:run` | Full production build, then run locally with Electron. |
| `npm run typecheck` | `tsc -b tsconfig.json`. |
| `npm run lint` | ESLint (`--max-warnings 0`). |
| `npm run test` | Vitest run. |
| `npm run test:coverage` | Vitest with coverage. |
| `npm run test:renderer` / `test:integration` / `test:contract` | Targeted test layers. |
| `npm run test:e2e` | Production build then Playwright Electron E2E. |
| `npm run build:prod` | `rimraf dist` then native desktop, renderer, Electron and relay builds. |
| `npm run build:renderer` / `build:electron` / `build:relay` | Individual build targets. |
| `npm run build:native:desktop` | Build the iroh sidecar (requires Rust Cargo). |
| `npm run build:mobile:android` | Build the Android APK (requires Flutter + Android NDK). |
| `npm run check:boundaries` | Enforce the architecture boundaries. |
| `npm run package` / `package:win` / `package:mac` / `package:dir` | electron-builder for the current platform, Windows NSIS, macOS DMG, or an unpacked directory. |
| `npm run package:verify` | Build and audit package contents. |
| `npm run remote:relay` / `remote:relay:package` | Run or package the browser relay. |
| `npm run i18n` / `i18n:check` / `i18n:stats` | Generate, check and report locale coverage. |
| `npm run assets:icons` | Regenerate the app icon. |
| `npm run clean` | Remove rebuildable artifacts. |

### Testing and quality

- Coverage thresholds are `90` for statements, branches, functions and lines (`vitest.config.ts`).
- E2E drives the real Electron window with Playwright (`tests/e2e/`).
- CI runs `npm ci`, `i18n:check`, typecheck, lint, production builds, coverage and E2E on `windows-latest` and `macos-latest` for pushes, pull requests and **Actions → quality → Run workflow** (`.github/workflows/ci.yml`).
- A read-only planning job compares the stable version in `package.json` and both root lock entries with GitHub Latest. Only a newer version on `main` (or an initial release) builds Windows NSIS `.exe` and macOS `.dmg` installers through `package:win` / `package:mac`. Ordinary commits, PRs and other branches skip installers and publication; manual runs obey the same gate. Release installers are retained as `joi-windows` and `joi-macos` **Artifacts** for 14 days.
- After both platforms pass, a separate job rechecks Latest and publishes [GitHub Releases](https://github.com/LChJo/Joi/releases/latest) with a package-version tag. It generates version notes from the previous Latest tag to the current commit, uploads `.exe`, `.dmg` and `SHA256SUMS.txt` to a draft, then publishes it as Latest. Missing or failed notes stop publication. Published versions remain unchanged; interrupted drafts can resume only from the same commit.
- Package commands keep electron-builder publishing disabled (`--publish never`). Only the separate release job receives `contents: write` through the automatic `GITHUB_TOKEN`; no personal token is needed.

### Internationalization

- The single source of truth is `resources/locales/` (`en/` and `zh-CN/`, plus `manifest.json`).
- `npm run i18n:stats` reports coverage; `npm run i18n:check` is wired as the `prebuild:prod` gate.
- See [`docs/20-internationalization.md`](docs/20-internationalization.md) for architecture and maintenance steps.

### Packaging

- `electron-builder` produces Windows NSIS and macOS DMG installers (`package.json#build`, appId `com.aimana.joi`, output `release-joi/`).
- The Android release APK is written to `release-joi-mobile/` and currently uses a debug signing key (see [`docs/design/joi-android-c-package-verification.md`](docs/design/joi-android-c-package-verification.md)).
- Git ignores build outputs and `release-*/`.

---

## Project status

[v0.2.3](https://github.com/LChJo/Joi/releases/tag/v0.2.3) passed [Windows and macOS CI](https://github.com/LChJo/Joi/actions/runs/52515158440). The release includes both installers and `SHA256SUMS.txt`. The Windows installer is unsigned. The macOS app uses an ad hoc signature and has not been notarized by Apple. [Build the Android APK separately](apps/joi_mobile/README.md).

Joi is in early development. Live A2A integration, cross-device checks, extended runs and manual accessibility reviews have separate acceptance criteria. See the [release validation report](docs/09-release-validation-report.md) and [roadmap](docs/07-roadmap-and-acceptance.md).

---

## Documentation

- [Desktop groups, tasks and delivery](design/ui-redesign/spec.md)
- [Android interaction and acceptance](design/ui-redesign/mobile-spec.md)
- [Remote writing and Feishu](design/ui-redesign/remote-write.md)
- [Joi, Pi and workbench responsibilities](docs/adr/0002-unique-joi-pi-workbench-orchestration.md)
- [Sources and glossary](docs/00-sources-and-glossary.md)
- [Product requirements](docs/01-product-requirements.md)
- [UX specification](docs/02-ux-specification.md)
- [System architecture](docs/03-system-architecture.md)
- [Domain and runtime](docs/04-domain-and-runtime.md)
- [A2A integration](docs/05-a2a-integration.md)
- [Security and operations](docs/06-security-and-operations.md)
- [Roadmap and acceptance](docs/07-roadmap-and-acceptance.md)
- [Reference backend assessment](docs/08-reference-backend-assessment.md)
- [Release validation report](docs/09-release-validation-report.md)
- [Requirements traceability](docs/10-requirements-traceability.md)
- [Browser remote relay deployment](docs/11-browser-remote-relay-deployment.md)
- [Native iroh relay deployment](docs/12-native-iroh-relay-deployment.md)
- [Native Android remote manual test](docs/13-native-android-remote-manual-test.md)
- [Multi-agent runtime assessment](docs/14-joi-multi-agent-runtime-assessment.md)
- [Agent core completeness](docs/15-agent-core-completeness.md)
- [Result export acceptance](docs/19-result-export-acceptance.md)
- [Internationalization](docs/20-internationalization.md)
- Architecture decision records: [`docs/adr/`](docs/adr/)

Agent-facing command index: [`.agent/commands/`](.agent/commands/README.md).

---

## FAQ and troubleshooting

**Does Joi need a cloud account or a remote backend?**
Joi runs on your computer and stores its database locally. Online models, remote agents, Feishu and relays connect to their respective services. Model providers may require their own accounts or API keys.

**Where are my credentials stored?**
Through Electron `safeStorage` (`src/main/infrastructure/security/electron-credential-vault.ts`). If `safeStorage` is unavailable, Joi blocks new agent calls to keep secrets out of plaintext storage.

**Is there a CLI?**
Joi runs as a desktop app. You can also connect through the web UI or the paired Android app. There is no CLI.

**The LAN port is already in use.**
Joi stops the LAN listener and keeps loopback running. Free the port or choose another one, then retry (see section 12 of the [operations guide](docs/06-security-and-operations.md)).

**A migration failed.**
Joi enters read-only recovery mode. Export diagnostics and restore from a backup (see section 12 of the [operations guide](docs/06-security-and-operations.md)).

**Are the installers signed?**
The Windows installer is unsigned. The macOS app has an ad hoc signature and no notarization. See [Project status](#project-status).

**Where is the data stored?**
In Electron `userData` (SQLite database, artifacts and backups). Tests always use disposable temp directories and never read your real `userData`.

**Why is there no `.env` file?**
Joi reads a small set of environment variables and otherwise stores settings in SQLite. There is no `.env.example` in the repository; do not expect `.env` loading.

---

## Contributing

1. Map every behavior change to a documented acceptance criterion.
2. Add and run a failing test before implementing.
3. Keep external side effects behind an outbox with stable idempotency identifiers.
4. Use disposable SQLite, `userData` and credential fakes in tests — never read real Electron `userData`.
5. Never log or return tokens, cookies, CSRF values, message bodies, persona, memory text or A2A payloads.
6. Complete [change-scoped validation](#change-scoped-validation) before handing off; report actual results and relevant unverified scope.
7. Respect the layer boundaries in [`AGENTS.md`](AGENTS.md) and classify every new production directory in `scripts/architecture-boundaries.mjs`.

See [`AGENTS.md`](AGENTS.md) for the full repository guide and [`.agent/commands/`](.agent/commands/README.md) for the command index.

---

## License

**joi is released under the Apache License, Version 2.0** — the full text ships in [`LICENSE`](LICENSE), and the canonical copy is published at <https://www.apache.org/licenses/LICENSE-2.0>. Copyright 2026 aimana.

Third-party license texts that are bundled with the project live under `resources/licenses/`, and the offline font `resources/fonts/NotoSansSC.ttf` is licensed under the SIL Open Font License 1.1 (`resources/fonts/OFL.txt`). Those bundled components keep their own licenses.

You may use, modify and redistribute the project under Apache-2.0, including its express patent grant (Section 3); Sections 7 and 8 disclaim warranty and liability.

---

## Acknowledgements

- **Joi SDK** (Pi agent runtime) — `@joi-pi/pi-agent-core`, `@joi-pi/pi-ai`, `@joi-pi/pi-coding-agent`.
- **A2A Protocol** and its JavaScript SDK — `@a2a-js/sdk` `0.3.14`.
- **Claude Agent SDK** and **Codex SDK** for native partner engines.
- **iroh** for peer-to-peer remote transport.
- **Flutter** for the Android remote client.
- **Noto Sans SC** (SIL OFL 1.1) for offline export.
- The **AI Berkshire** MIT notice is retained for earlier releases.
