---
status: current
---

# Install omp-kit

This walkthrough takes a machine from no kit to a first verified rule check.
Every fenced `sh` step is re-parsed, and every `omp-kit` step must name a verb
that exists in `omp-kit --help`, by `bun test tests/cli/guides.test.ts` through
`scripts/check-guides.sh`.

## 1. Check the prerequisites

`omp-kit` itself needs Bun; the installer uses `curl`, `sh` and `git`, and the
first rule check wants a working OMP CLI.

```sh
bun --version
git --version
omp --version
```

If Bun is missing, install it from <https://bun.sh/docs/installation> and make
sure `$HOME/.bun/bin` is on `PATH`. The installer refuses to guess.

## 2. Install the latest release

```sh
curl -fsSL https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh | sh
export PATH="$HOME/.local/opt/omp-kit/bin:$PATH"
omp-kit --version
```

The installer places one release under `$HOME/.local/opt/omp-kit/releases/` and
a `bin/omp-kit` link beside it. It does not change your OMP profiles.

## 3. Inspect before changing anything

These are read-only and safe on a machine that already has a kit.

```sh
omp-kit status
omp-kit doctor
omp-kit capabilities --json
```

`status` reports whether the kit and OMP are present; `doctor` lists findings
without repairing them; `capabilities` prints the commands this build can run.

## 4. Take the first safe step

```sh
omp-kit quickstart
```

`quickstart` prints the first commands worth running and what each one proves.
Rules, policy and extensions stay unapplied until you run an `apply` verb
yourself.

## Next

- [Plan a change](plan.md) — score a plan and convert it to beads.
- [Land a change](land.md) — isolate, land, and close with a verifier.
- [Cut a release](release.md) — the maintainer route from green main to a
  published archive.
