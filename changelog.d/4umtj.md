### Fixed

- macOS release SBOMs no longer list SQLite or ICU as bundled components, because macOS supplies both. Fixture paths under the macOS `/var` alias are canonicalized before product path-safety checks.
