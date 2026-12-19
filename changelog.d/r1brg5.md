### Fixed
- **A raw `wrangler pages deploy` (or `wrangler deploy`) is refused before it runs in any project that carries `frontend.foundations.json`, and the refusal names `omp-kit site publish` as the only deploy path.**
  Deploying around the kit skipped the owner-approved story, the picked direction, every review of the exact
  page, and the site and frontend checks that `omp-kit site publish` requires. Projects without the file and
  non-deploy wrangler commands (dev, login, list, `--version`, `--dry-run`) are unchanged. A break-glass needs
  a `Frontend-Gate-Break-Glass: J-YYYY-MM-DD-NN` line recorded on the bead the seat owns.

Bead: ompkit-r1brg5
