# Conversation workspace dependencies

The desktop Git adapter uses **simple-git 4.0.2** (MIT) with a callable, installed Git binary. The renderer uses **diff2html 3.4.56** (MIT) to parse diffs and renders the parsed structure as React text. No raw diff HTML is injected. Git commands are constructed in infrastructure from an allowlist; user input never supplies a cwd, executable, command, remote URL or force flag.

Sources: [simple-git](https://github.com/steveukx/git-js), [diff2html](https://github.com/rtfpessoa/diff2html). Dugite was also considered; simple-git keeps the existing installed-Git workflow without adding a bundled Git distribution to the desktop package.

The packaged `resources/licenses` directory contains the complete simple-git and diff2html MIT licenses, the bundled `diff` BSD-3-Clause license and `@profoundlogic/hogan` Apache-2.0 license. npm retains the dependencies' own license files as well.

Remote Git operations use the user's existing Git configuration and credential helpers. The application neither reads nor returns credentials. Missing Git, missing upstream configuration and unsuccessful authentication are reported as unavailable/failed operations. A pull uses fast-forward only; the UI does not expose force push, reset-hard, clean or credential entry.

Conversation sessions use `@joi-pi/pi-agent-core`, `@joi-pi/pi-ai` and `@joi-pi/pi-coding-agent` from [Joi SDK 0.2.0](https://github.com/LChJo/Joi-pi/releases/tag/joi-sdk-v0.2.0) and `typebox` 1.3.27. npm verifies all three GitHub archives against `package-lock.json`. They ship in production dependencies for offline loading. See [ADR 0035](adr/0035-sdk-owned-pi-sessions.md) for session and compaction ownership.

The [desktop SDK integration](pi-subagents-migration.md) describes the built-in agent roles, public page reader, and responsibilities of the desktop host.
