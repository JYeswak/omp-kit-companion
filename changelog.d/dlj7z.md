### Fixed
- A seat's bash call that kills by name or pattern (`pkill`, `killall`, `kill $(pgrep ...)`, `pgrep ... | xargs kill`) is now stopped before it runs, with the remedy named, instead of only being reminded afterwards. Wrapped forms (`sh -c`, `ssh host pkill`, `env pkill`) are not covered by this rule.
