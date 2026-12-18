### Fixed

- **A revision-qualified file reference is no longer counted as a second component.** A bead whose
  acceptance names the same file at another revision (for example `git show HEAD~1:scripts/measure.py`)
  was scored as two components (`HEAD~1:scripts/measure` and `scripts/measure`), so `bead_breadth`
  failed on a bead whose real product footprint sat at the limit. The path parser now strips a git
  revision qualifier (`HEAD~1:`, `HEAD^`, a hex sha, `@`, `@{...}`) before treating a token as a path,
  and leaves a directory that merely spells such a word alone.

Bead: ompkit-1ra0d.254
