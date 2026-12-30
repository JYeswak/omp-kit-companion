---
status: current
---

# Credits

Almost every tool the kit drives is **Jeffrey Emanuel's** ([Dicklesworthstone](https://github.com/Dicklesworthstone))
work, and his planning method is the basis of [`skills/jeff-planning-enhanced`](../skills/jeff-planning-enhanced/SKILL.md).
His skill library, **JSM**, is a paid service at <https://jeffreys-skills.md>: install a skill from it
there and pay him for it, not us. The kit runs inside the OMP agent host (`omp`, can1357 / oh-my-pi)
and, on some machines, the Tern host (Stencil), and it calls agent models — each is its author's work,
credited in the rows below.

This is the full list behind [docs/setup.md](setup.md): every tool the kit tells a reader to install,
whose work it is, and where to get it.

| Tool | Author | What the kit uses it for | Where to get it |
|---|---|---|---|
| `ntm` | Jeffrey Emanuel (Dicklesworthstone) | Tmux sessions for AI coding agents | <https://github.com/Dicklesworthstone/ntm> |
| `br` | Jeffrey Emanuel (Dicklesworthstone) | Agent-first issue tracker (beads) | <https://github.com/dicklesworthstone/homebrew-tap> |
| `bv` | Jeffrey Emanuel (Dicklesworthstone) | TUI viewer over the beads tracker | <https://github.com/dicklesworthstone/homebrew-tap> |
| `dcg` | Jeffrey Emanuel (Dicklesworthstone) | Destructive-command guard | <https://github.com/dicklesworthstone/homebrew-tap> |
| `slb` | Jeffrey Emanuel (Dicklesworthstone) | Two-person authorization for dangerous commands | <https://github.com/Dicklesworthstone/slb> |
| `ubs` | Jeffrey Emanuel (Dicklesworthstone) | Bug-scan review over paths | <https://github.com/dicklesworthstone/homebrew-tap> |
| `rch` | Jeffrey Emanuel (Dicklesworthstone) | Remote compilation offload | <https://github.com/dicklesworthstone/homebrew-tap> |
| `dsr` | Jeffrey Emanuel (Dicklesworthstone) | Fallback release infrastructure | <https://github.com/Dicklesworthstone/doodlestein_self_releaser> |
| `ru` | Jeffrey Emanuel (Dicklesworthstone) | GitHub repo syncing | <https://github.com/dicklesworthstone/homebrew-tap> |
| `cass` | Jeffrey Emanuel (Dicklesworthstone) | Search over coding-agent histories | <https://github.com/dicklesworthstone/homebrew-tap> |
| `cm` | Jeffrey Emanuel (Dicklesworthstone) | Agent context and memory (`cm context`) | <https://github.com/Dicklesworthstone/cass_memory_system> |
| `caam` | Jeffrey Emanuel (Dicklesworthstone) | Account switching for AI CLIs | <https://github.com/dicklesworthstone/homebrew-tap> |
| `sbh` | Jeffrey Emanuel (Dicklesworthstone) | Disk-space guardian | <https://github.com/Dicklesworthstone/storage_ballast_helper> |
| `pt` | Jeffrey Emanuel (Dicklesworthstone) | Process triage | <https://github.com/Dicklesworthstone/process_triage> |
| `rano` | Jeffrey Emanuel (Dicklesworthstone) | Network observer for AI CLIs | <https://github.com/Dicklesworthstone/rano> |
| `ms` | Jeffrey Emanuel (Dicklesworthstone) | Mine sessions to generate skills | <https://github.com/Dicklesworthstone/meta_skill> |
| `ee` | Jeffrey Emanuel (Dicklesworthstone) | Resume recent session end-state and open loops | <https://github.com/dicklesworthstone/homebrew-tap> |
| `vc` | Jeffrey Emanuel (Dicklesworthstone) | Probed stack entry (vibe_cockpit) | <https://github.com/Dicklesworthstone/vibe_cockpit> |
| `ft` | Jeffrey Emanuel (Dicklesworthstone) | Swarm-native terminal platform (frankenterm) | <https://github.com/Dicklesworthstone/frankenterm> |
| `fg` | Jeffrey Emanuel (Dicklesworthstone) | Git workflows (frankengit) | <https://github.com/Dicklesworthstone/frankengit> |
| `fad` | Jeffrey Emanuel (Dicklesworthstone) | Installed coding-agent detection | <https://github.com/Dicklesworthstone/franken_agent_detection> |
| `tru` | Jeffrey Emanuel (Dicklesworthstone) | Probed stack entry (toon_rust) | <https://github.com/Dicklesworthstone/toon_rust> |
| `giil` | Jeffrey Emanuel (Dicklesworthstone) | Image downloader for cloud links | <https://github.com/Dicklesworthstone/giil> |
| `xf` | Jeffrey Emanuel (Dicklesworthstone) | X data archive search | <https://github.com/Dicklesworthstone/xf> |
| `skillranker` | Jeffrey Emanuel (Dicklesworthstone) | Probed stack entry (skillranker) | <https://github.com/Dicklesworthstone/skillranker> |
| `csctf` | Jeffrey Emanuel (Dicklesworthstone) | Chat share-link converter | <https://github.com/dicklesworthstone/homebrew-tap> |
| `acfs` | Jeffrey Emanuel (Dicklesworthstone) | Fleet worker coordination | <https://github.com/Dicklesworthstone/agentic_coding_flywheel_setup> |
| `apr` | Jeffrey Emanuel (Dicklesworthstone) | Plan revision | <https://github.com/Dicklesworthstone/automated_plan_reviser_pro> |
| `casr` | Jeffrey Emanuel (Dicklesworthstone) | Resume a coding-agent session in a different agent | <https://github.com/Dicklesworthstone/cross_agent_session_resumer> |
| `ovnfs` | Jeffrey Emanuel (Dicklesworthstone) | Isolated copy-on-write checkouts for agent work | <https://github.com/dicklesworthstone/homebrew-tap> |
| `bun` | Oven (Jarred Sumner) | The runtime the kit and its first rule check run on | <https://bun.sh/docs/installation> |
| `git` | The Git project | Version control and exact tag lookup | <https://git-scm.com> |
| `gh` | GitHub, Inc. | Release attestation verification | <https://cli.github.com> |
| `python3` | Python Software Foundation | Installer and the `.py` gate members | <https://www.python.org> |
| `curl` | Daniel Stenberg and the curl project | Installer downloads | <https://curl.se> |
| `docker` | Docker, Inc. | Contributors' pinned shellcheck container | <https://docs.docker.com> |
| `omp` | can1357 / oh-my-pi | Runs the matcher, the rules and the models the kit addresses | <https://github.com/can1357/oh-my-pi> |
| `tern` | Stencil (stencil-hq) | Terminal host; seats address as `tern:<id>` | <https://github.com/stencil-hq/tern-sdk> |
| `node` | OpenJS Foundation | JavaScript runtime for contributor tooling and the TypeScript type floor | <https://nodejs.org> |
| `tsc` | Microsoft (TypeScript) | TypeScript type check | <https://www.typescriptlang.org> |
| `vb` | Vercel | Board tasks, messages and seat identity | <https://www.npmjs.com/package/@vercel/board> |

Licenses stay with each project. Most of Jeffrey's public repositories carry `MIT License (with
OpenAI/Anthropic Rider)` (SPDX `LicenseRef-MIT-OpenAI-Anthropic-Rider`), which permits our use and
requires any redistribution to carry his rider unmodified; [`scripts/site/scenes/`](../scripts/site/scenes/LICENSE)
is the one place the kit redistributes his code, and it ships that license beside it. The kit
redistributes no other tool — it calls each where it is installed and points you to its source above.

The machine-readable record of kit files derived from his published skill library, with source,
license and redistribution status, is [`config/credits/derived.json`](../config/credits/derived.json).
The credit gate itself is `CREDIT1` in
[`skills/frontend-foundations/SKILL.md`](../skills/frontend-foundations/SKILL.md).
