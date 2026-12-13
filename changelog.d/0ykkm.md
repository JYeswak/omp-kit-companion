### Fixed

- Release signing now recovers by itself when securityd refuses the configured signing keychain path: it verifies the same password file against a fresh owner-only copy and uses the copy for the rest of the run, then removes or relocks the copy on every exit path. Removal is verified, and a copy that survives fails the run naming its path instead of reporting success.
