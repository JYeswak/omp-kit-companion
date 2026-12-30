### Added

- Blind Infisical identities can now be verified before use against a server-side denial matrix for every value-returning route: secret list, raw read, export, version history, and imports. Each route is marked value-returning, any response carrying a secret value or value field is reported as a leak, and a stub that leaks on any route fails the run. (`ompkit-wbeoi.17`)
