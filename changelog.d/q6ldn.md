### Fixed
- The hosted CI suites are green again: the shallow-export verify test and the shared verify fixture repositories now create their own `main` branch instead of inheriting the host's default branch, and the post-push debounce test expects the newest-first start order, so a change to the verdict starter now selects it (ompkit-q6ldn).
