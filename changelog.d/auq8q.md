### Changed

- `omp-kit ovnfs-land` now refuses to publish a commit whose workflow diff adds a billed GitHub Actions runner (such as a larger-runner label or macOS/Windows on a private repository), using the same runner-policy judgement as `pr open` and `land`; a refusal leaves `origin/main` unchanged. (`ompkit-auq8q`)
