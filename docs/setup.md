---
status: current
---

# External tools setup

Every external tool the kit uses: whether it is required, what kit feature it
enables, how to install it on macOS and Linux, the command that verifies it,
and what the kit does when it is absent.

Every tool below is third-party. Almost all of them are **Jeffrey Emanuel's**
([Dicklesworthstone](https://github.com/Dicklesworthstone)) work. [Credits](credits.md)
names each author and where to get it, and his skill library (JSM) is a paid service at
<https://jeffreys-skills.md>.

This table is test-pinned: `tests/cli/setup-tools.test.ts` fails when
`omp-kit doctor --scope dicklesworthstone --json` probes a tool with no row
here, so the two cannot drift. The doctor's probe list is the registry in
`src/diagnostics.ts` (`STACK_SOURCE`); the test reads the same list through
the doctor command.

Probed stack tools carry a tier. `core` tools (`ntm`, `br`, `bv`, `dcg`,
`ovnfs`) are installed first; a core tool behind its latest release makes the
doctor report DEGRADED. `optional` tools are installed when wanted; one behind
its latest release is informational only. A tool with no release feed (`ovnfs`)
is never reported behind.

| Tool | Required | Enables | Install (macOS) | Install (Linux) | Verify | When absent |
|---|---|---|---|---|---|---|
| `omp` | required for OMP-facing verbs | Matcher and OMP status, not the standalone installer | Bring your own OMP install with `omp` on PATH | Bring your own OMP install with `omp` on PATH | `omp --version` | The first rule check refuses; the installer does not install OMP |
| `bun` | required for the first rule check and contributor tests | Runs the OMP matcher and can fetch the matching OMP source package | [Install Bun](https://bun.sh/docs/installation) | [Install Bun](https://bun.sh/docs/installation) | `bun --version` | Open a new shell or add `$HOME/.bun/bin` to PATH, then retry the first rule check; the standalone installer does not require Bun |
| `git` | required for the attached release bundle route | Anonymous exact tag lookup, version control and archive exports | Xcode Command Line Tools or `brew install git` | Distro package (`apt`, `dnf`, `pacman`) | `git --version` | The attached bundle route refuses `KIT_ATTESTATION_SOURCE_UNVERIFIED` without changing the launcher |
| `gh` | bootstrapped when absent | Attestation verification from a local bundle; no login needed | `brew install gh` or let the installer download its pinned checksummed copy | The GitHub CLI apt/dnf repository from cli.github.com (Ubuntu 24.04's distro package is too old) or the pinned copy | `gh --version` (2.69+) | The installer downloads and checks GitHub CLI 2.108.0 itself; only a failed bootstrap refuses `KIT_ATTESTATION_VERIFIER_UNAVAILABLE` |
| `python3` | required | Installer (`get.sh` runs `install.sh`, which runs `install.py`), `.py` gate members | Xcode CLT or `brew install python` | Distro package | `python3 --version` (3.9+, 3.11+ for the regexploit gate) | Python-based gates refuse with named errors instead of running |
| `curl` | required | Installer downloads | Ships with macOS | Distro package | `curl --version` | The installer fails before downloading anything |
| `docker` | optional | Contributors' pinned shellcheck container | `brew install --cask docker` | See docker.com and the distro docs | `docker --version` | Container-backed lint reports the missing runner instead of passing (slice-verify: `SHELLCHECK_UNAVAILABLE`) |
| `tern` | optional | Terminal host; seats address as `tern:<id>` | Tern host terminal (no kit install) | Tern host terminal (no kit install) | Address a `tern:<id>` seat | The kit runs headless; `tern:`-addressed sends without a host refuse `OBSERVATION_UNKNOWN` with zero sends |
| `node` | optional | JavaScript runtime for contributor tooling and the TypeScript type floor | `brew install node` | Distro package (`nodejs`) | `node --version` | TypeScript checks report the missing runtime or use Bun; core kit verbs keep working |
| `tsc` | optional | TypeScript type check for the type floor | Install TypeScript with the toolkit at typescriptlang.org | Install TypeScript with the toolkit at typescriptlang.org | `tsc --version` | Type checks report the missing compiler or fall back to the available runtime |
| `vb` | optional | Board tasks, messages and seat identity (`vb/Board`) | Install the Board CLI package from npm (see docs/credits.md) | Install the Board CLI package from npm (see docs/credits.md) | `vb --version` or `OMP_KIT_BOARD_CLI` | Board-backed commands refuse with `BOARD_CLI_UNAVAILABLE`; other kit commands run |
| `ntm` | core | Tmux sessions for AI coding agents | `brew install dicklesworthstone/tap/ntm` | `brew install dicklesworthstone/tap/ntm` | `ntm --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `br` | core | Agent-first issue tracker | `brew install dicklesworthstone/tap/br` | `brew install dicklesworthstone/tap/br` | `br --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `bv` | core | TUI viewer for the beads tracker | `brew install dicklesworthstone/tap/bv` | `brew install dicklesworthstone/tap/bv` | `bv --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `dcg` | core | Destructive-command guard | `brew install dicklesworthstone/tap/dcg` | `brew install dicklesworthstone/tap/dcg` | `dcg --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `slb` | optional | Two-person authorization for dangerous commands | `brew install dicklesworthstone/tap/slb` | `brew install dicklesworthstone/tap/slb` | `slb --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `ubs` | optional | Bug-scan review over paths | `brew install dicklesworthstone/tap/ubs` | `brew install dicklesworthstone/tap/ubs` | `ubs --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `rch` | optional | Remote compilation offload | `brew install dicklesworthstone/tap/rch` | `brew install dicklesworthstone/tap/rch` | `rch --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `dsr` | optional | Fallback release infrastructure | No tap formula; build from github.com/Dicklesworthstone/doodlestein_self_releaser | No tap formula; build from github.com/Dicklesworthstone/doodlestein_self_releaser | `dsr --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `ru` | optional | GitHub repo syncing | `brew install dicklesworthstone/tap/ru` | `brew install dicklesworthstone/tap/ru` | `ru --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `cass` | optional | Search over coding-agent histories | `brew install dicklesworthstone/tap/cass` | `brew install dicklesworthstone/tap/cass` | `cass --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `cm` | optional | Agent context and memory (`cm context`) | No tap formula; build from github.com/Dicklesworthstone/cass_memory_system | No tap formula; build from github.com/Dicklesworthstone/cass_memory_system | `cm --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `caam` | optional | Account switching for AI CLIs | `brew install dicklesworthstone/tap/caam` | `brew install dicklesworthstone/tap/caam` | `caam --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `sbh` | optional | Disk-space guardian | No tap formula; build from github.com/Dicklesworthstone/storage_ballast_helper | No tap formula; build from github.com/Dicklesworthstone/storage_ballast_helper | `sbh --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `pt` | optional | Process triage | No tap formula; build from github.com/Dicklesworthstone/process_triage | No tap formula; build from github.com/Dicklesworthstone/process_triage | `pt --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `rano` | optional | Network observer for AI CLIs | No tap formula; build from github.com/Dicklesworthstone/rano | No tap formula; build from github.com/Dicklesworthstone/rano | `rano --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `ms` | optional | Mine sessions to generate skills | No tap formula; build from github.com/Dicklesworthstone/meta_skill | No tap formula; build from github.com/Dicklesworthstone/meta_skill | `ms --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `ee` | optional | Resume recent session end-state and open loops | `brew install dicklesworthstone/tap/ee` | `brew install dicklesworthstone/tap/ee` | `ee --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `vc` | optional | Probed stack entry (vibe_cockpit) | No tap formula; build from github.com/Dicklesworthstone/vibe_cockpit | No tap formula; build from github.com/Dicklesworthstone/vibe_cockpit | `vc --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `ft` | optional | Swarm-native terminal platform | No tap formula; build from github.com/Dicklesworthstone/frankenterm | No tap formula; build from github.com/Dicklesworthstone/frankenterm | `ft --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `fg` | optional | Git workflows (frankengit) | No tap formula; build from github.com/Dicklesworthstone/frankengit | No tap formula; build from github.com/Dicklesworthstone/frankengit | `fg --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `fad` | optional | Installed coding-agent detection | No tap formula; build from github.com/Dicklesworthstone/franken_agent_detection | No tap formula; build from github.com/Dicklesworthstone/franken_agent_detection | `fad --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `tru` | optional | Probed stack entry (toon_rust) | No tap formula; build from github.com/Dicklesworthstone/toon_rust | No tap formula; build from github.com/Dicklesworthstone/toon_rust | `tru --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `giil` | optional | Image downloader for cloud links | No tap formula; build from github.com/Dicklesworthstone/giil | No tap formula; build from github.com/Dicklesworthstone/giil | `giil --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `xf` | optional | X data archive search | `brew install dicklesworthstone/tap/xf` | `brew install dicklesworthstone/tap/xf` | `xf --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `skillranker` | optional | Probed stack entry (skillranker) | No tap formula; build from github.com/Dicklesworthstone/skillranker | No tap formula; build from github.com/Dicklesworthstone/skillranker | `skillranker --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `csctf` | optional | Chat share-link converter | `brew install dicklesworthstone/tap/csctf` | `brew install dicklesworthstone/tap/csctf` | `csctf --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `acfs` | optional | Fleet worker coordination | No tap formula; build from github.com/Dicklesworthstone/agentic_coding_flywheel_setup | No tap formula; build from github.com/Dicklesworthstone/agentic_coding_flywheel_setup | `acfs --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `apr` | optional | Plan revision | No tap formula; build from github.com/Dicklesworthstone/automated_plan_reviser_pro | No tap formula; build from github.com/Dicklesworthstone/automated_plan_reviser_pro | `apr --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `casr` | optional | Resume a coding-agent session in a different agent | No tap formula; build from github.com/Dicklesworthstone/cross_agent_session_resumer | No tap formula; build from github.com/Dicklesworthstone/cross_agent_session_resumer | `casr --version` | Doctor reports `absent` and names the install source; kit features needing it are unavailable |
| `ovnfs` | core | Isolated copy-on-write checkouts for agent work (`ovnfs new`) | Install the `ovnfs` release binary onto PATH; no tap formula and no release feed, so the doctor never reports it behind | Install the `ovnfs` release binary onto PATH; no tap formula and no release feed, so the doctor never reports it behind | `ovnfs --version` | Doctor reports `absent`; workers cannot open an isolated checkout |

## Core toolkit install

The release-pinned installer command also provisions the core toolkit from the
verified release's pinned `scripts/core-tools.json` manifest: `omp`, `bun`,
`br`, `bv`, `ovnfs` and `dcg`. Every downloaded artifact is checked against its
pinned SHA-256 before it is written to `<prefix>/bin` (or the tool's verified
bundle directory), and the installed versions and checksums are recorded in
`<prefix>/core-tools-receipt.json`. The installer fails closed
(`CORE_TOOL_CHECKSUM_MISMATCH`, `CORE_TOOLS_MANIFEST` or archive validation
refusals) rather than accepting an unverified tool.

When a tool has no pin for the current platform, or a release carries no core
tools manifest, the installer records and prints that tool's documented
`absent_default` instead of inventing an install. `omp-kit status` and
`omp-kit doctor` still complete and report the absent tool's path and state
from PATH; features that need the absent tool refuse as documented in the
table above and in [the install guide](guides/install.md).

## Manual install

`get.sh` is the documented install command. It takes one optional explicit
release tag (`sh -s -- vX.Y.Z`) to pin the version; without one it resolves the
newest published tag. To inspect every step, read the installer before it runs,
or avoid the pipe and do by hand what it does (`X.Y.Z` is the release without
its `v`; every step before the last two writes only to the temporary directory):

```sh
KIT_VERSION=X.Y.Z
KIT_INDEX="https://github.com/JYeswak/omp-kit-companion/releases/download/v${KIT_VERSION}/release-index.json"
KIT_RAW="https://raw.githubusercontent.com/JYeswak/omp-kit-companion/v${KIT_VERSION}/installer"
KIT_INSTALLER=$(mktemp -d "${TMPDIR:-/tmp}/omp-kit-installer.XXXXXXXX")
curl -fsSL -o "$KIT_INSTALLER/install.sh" "$KIT_RAW/install.sh"
curl -fsSL -o "$KIT_INSTALLER/install.py" "$KIT_RAW/install.py"
sh "$KIT_INSTALLER/install.sh" --version "$KIT_VERSION" --index "$KIT_INDEX" --prefix "$HOME/.local/opt/omp-kit" --dry-run
sh "$KIT_INSTALLER/install.sh" --version "$KIT_VERSION" --index "$KIT_INDEX" --prefix "$HOME/.local/opt/omp-kit"
export PATH="$HOME/.local/opt/omp-kit/bin:$PATH"
```

Or clone the tag (`git clone --depth 1 --branch "v$KIT_VERSION" https://github.com/JYeswak/omp-kit-companion.git`)
and run `sh omp-kit-companion/installer/install.sh` with the same flags.

### Verify published checksums

Every release attaches `SHA256SUMS` over `release-index.json` and its platform
archives. To verify a downloaded archive independently, set the exact published
tag and target, fetch the checksum file and archive, and check them:

```sh
KIT_TAG=vX.Y.Z
KIT_TARGET=darwin-arm64-none
mkdir -p "$HOME/Downloads/omp-kit-$KIT_TAG" && cd "$HOME/Downloads/omp-kit-$KIT_TAG"
curl -fsSL -O "https://github.com/JYeswak/omp-kit-companion/releases/download/$KIT_TAG/SHA256SUMS"
curl -fsSL -O "https://github.com/JYeswak/omp-kit-companion/releases/download/$KIT_TAG/omp-kit-$KIT_TAG-$KIT_TARGET.tar.gz"
grep -F "  omp-kit-$KIT_TAG-$KIT_TARGET.tar.gz" SHA256SUMS | shasum -a 256 -c -
```

Use `linux-arm64-gnu` or `linux-x64-gnu` for `KIT_TARGET` on Linux, and replace
`shasum -a 256 -c -` with `sha256sum -c -` where `shasum` is unavailable. Success
looks like `omp-kit-vX.Y.Z-<target>.tar.gz: OK`. This manual `SHA256SUMS` check
supplements the installer's own release-index, archive digest and Sigstore/SLSA
provenance verification; it does not replace them.

For the first proof, use the [README's release-pinned example](../README.md#first-rule-check)
with Bun and OMP on PATH. No pre-warmed [OMP source cache](omp-source-cache.md)
or GitHub login is required.

## Isolated checkouts

A checkout made with `ovnfs` does not carry the gitignored `node_modules`, and a bare
`bun install` can be refused by the install guard when the shell cwd is not the checkout.
From the checkout root run:

```sh
sh scripts/checkout-deps.sh .
npx tsc --noEmit
```

`checkout-deps.sh` verifies the checkout's `package.json`, `bun.lock` and package name, then
runs the lockfile-pinned `bun install --frozen-lockfile --ignore-scripts` for that checkout.
A directory without those project files is refused in one line. The install guard is unchanged:
a direct `bun install` outside an owned project is still refused.

## When the installer refuses

Nothing is written to the prefix until every check passes. A refusal names its cause:

- `install: curl is required.` or `installer: Python 3 is required`: a prerequisite is missing. Install it (rows above) and run the command again.
- `install: could not resolve the latest omp-kit release`: github.com is unreachable. Check the network and retry.
- `installer: unsupported platform`: only darwin-arm64, linux-arm64-gnu and linux-x64-gnu are published. Build from source or use a supported host.
- `installer: GNU libc not detected; refusing a GNU build`: a musl Linux host. Use a glibc host.
- `KIT_ATTESTATION_VERIFIER_UNAVAILABLE`: the pinned GitHub CLI bootstrap could not download, checksum or extract GitHub CLI 2.108.0, or the `gh` on PATH is too old to have `gh attestation verify --source-digest` (the message then names `unknown command` or `unknown flag`). It need not be logged in; check the network, or install GitHub CLI 2.69 or newer (`brew install gh`, or the apt/dnf repository on cli.github.com: the Ubuntu 24.04 distro package is 2.45).
- `KIT_ATTESTATION_SOURCE_UNVERIFIED`: install Git, verify `git --version` and check that `github.com` is reachable. If the public GitHub commit API is rate limited or unavailable, the installer falls back to the exact anonymous `git ls-remote` tag lookup; install Git and ensure `github.com` is reachable.
- `KIT_ATTESTATION_UNVERIFIED`, `KIT_ATTESTATION_SOURCE_UNVERIFIED`, `KIT_ATTESTATION_BUNDLE_*`: the archive does not match its signed provenance. Do not install it; report the release.
