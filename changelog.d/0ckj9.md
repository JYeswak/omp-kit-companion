### Fixed

- Isolated checkouts can now install their own frozen dependencies with `sh scripts/checkout-deps.sh .` (from the checkout root) before `npx tsc --noEmit`; the script validates the checkout manifest and package name, and the install guard still refuses a direct `bun install` outside an owned project.
