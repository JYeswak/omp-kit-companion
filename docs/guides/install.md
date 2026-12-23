---
status: current
---

# Install OMP, then omp-kit

By the end you have OMP and omp-kit installed and one check that proves it.

## 1. Check the prerequisites

The installers need `curl`, `sh` and `git`. `omp-kit` itself needs Bun, and
its installer also requires Python 3 and GitHub CLI 2.69 or newer (the
installer checks for both before it installs anything).

```sh
bun --version
python3 --version
curl --version
command -v sh
git --version
gh --version
```

Success looks like a version number printed for each tool, and a path
printed for `sh`. If Bun is missing, install it from
<https://bun.sh/docs/installation> and make sure `$HOME/.bun/bin` is on
`PATH`. The installer refuses to guess. If Python 3 is missing, install it
from <https://www.python.org/downloads/>. If GitHub CLI 2.69 or newer is
missing, install it from <https://cli.github.com>.

## 2. Install OMP

Install OMP first, from its official public installer:

```sh
curl -fsSL https://omp.sh/install | sh
export PATH="$HOME/.local/bin:$PATH"
omp --version
```

Success looks like `omp/` followed by a version number. The installer
places `omp` under `$HOME/.local/bin`; add that directory to `PATH` so the
`omp` command resolves in new shells.

## 3. Install omp-kit

```sh
curl -fsSL \
  https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh | sh
export PATH="$HOME/.local/opt/omp-kit/bin:$PATH"
omp-kit --version
```

Success looks like `omp-kit` followed by a version number. The installer
places one release under `$HOME/.local/opt/omp-kit/releases/` and a
`bin/omp-kit` link beside it. It does not change your OMP profiles.

## Extra tools for each job

Some jobs need a second public tool, installed separately. `omp-kit` does not
install these for you.

### `br` for planning and finding work

Planning conversion and `planning skills` write and read native beads
through `br`, and `next` recommends work from the bead graph. Download the
prebuilt release archive and its `.sha256` sidecar, verify the archive
before extracting it, then install the binary:

```sh
cd "$HOME/Downloads"
curl -fsSLO \
  https://github.com/Dicklesworthstone/beads_rust/releases/download/v0.7.6/br-0.7.6-linux_amd64.tar.gz
curl -fsSLO \
  https://github.com/Dicklesworthstone/beads_rust/releases/download/v0.7.6/br-0.7.6-linux_amd64.tar.gz.sha256
sha256sum -c br-0.7.6-linux_amd64.tar.gz.sha256
tar -xzf br-0.7.6-linux_amd64.tar.gz
install -m 0755 br "$HOME/.local/bin/br"
br --version
```

Success looks like `br-0.7.6-linux_amd64.tar.gz: OK` from `sha256sum -c`,
then a version from `br --version`. The published `.sha256` sidecar covers
the `.tar.gz` archive itself, not the extracted binary, so always verify
the archive before extracting. For other platforms, follow the public
install docs at
<https://github.com/Dicklesworthstone/beads_rust/blob/main/docs/INSTALLING.md>.

### `ovnfs` for isolated checkouts used by `land`

```sh
curl -fsSL https://stencil.so/ovnfs.sh | sh
```

On Linux, `ovnfs` also needs `fuse3`; see <https://github.com/stencil-hq/ovnfs>.
Land uses a fresh checkout so the main tree stays untouched.

Check both are present with one command:

```sh
command -v br; command -v ovnfs
```

Success looks like one path printed for each tool. If either is missing,
install it from the source above before the job that needs it. `omp-kit
doctor` does not yet report these two, so do not rely on it as the only
check.

## 4. Prove it worked

Run both version commands together; both must print a version:

```sh
omp --version
omp-kit --version
```

Success looks like two version lines: one starting `omp/` and one starting
`omp-kit`.

## 5. Inspect before changing anything

These are read-only and safe on a machine that already has a kit.

```sh
omp-kit status
omp-kit doctor
omp-kit capabilities --json
```

`status` reports whether the kit and OMP are present; `doctor` lists findings
without repairing them; `capabilities` prints the commands this build can run.
Success looks like output from all three, with no command erroring out.

## 6. Take the first safe step

```sh
omp-kit quickstart
```

Success looks like a list of first commands worth running and what each one
proves. Rules, policy and extensions stay unapplied until you run an `apply`
verb yourself.

## Next

- [Find your next piece of work](find-work.md) — ask `next` for a
  recommendation.
- [Plan a change](plan.md) — score a plan and convert it to beads.
- [Land a change](land.md) — isolate, land, and close with a verifier.

Cutting a kit release is for maintainers; see [Cut a release](release.md).
