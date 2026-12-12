### Fixed

- `pr open` no longer creates a second pull request when one already exists. It looks the open pull request up by the short branch and by the head commit, requires both answers, refuses `PR_AMBIGUOUS` when more than one record matches, and refuses `PR_BASE_MISMATCH` when the record targets another base, instead of taking the first row or creating anew.