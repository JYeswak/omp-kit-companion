### Fixed

- Fix: `clean-closes` counts a new-module planted-parent import failure (`Cannot find module ...plant-absent` with a nonzero fail count) as pinned evidence, while zero-match filters and bare non-zero exits stay vacuous.
- Fix: `clean-closes` human mode prints the one-line `clean X of Y closed since ...` summary, carried in `data.text`.
