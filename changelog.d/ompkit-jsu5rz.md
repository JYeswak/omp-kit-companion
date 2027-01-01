### Fixed

- Static box existence resolves relative paths under a literal leading `cd` directory and `--root`/`-C` bases, and admits `node_modules/.bin` tools declared in the package.json beside node_modules; undeclared tools and missing test files still refuse.
