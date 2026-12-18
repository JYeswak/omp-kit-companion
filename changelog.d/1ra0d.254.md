### Fixed

- **A revision-qualified file reference is no longer counted as a second component.** A bead whose
  acceptance names the same file at another revision (for example `git show HEAD~1:scripts/measure.py`)
  was scored as two components (`HEAD~1:scripts/measure` and `scripts/measure`), so `bead_breadth`
  failed on a bead whose real product footprint sat at the limit. The path parser now strips a git
  revision qualifier (`HEAD~1:`, `HEAD^`, a hex sha, `@`, `@{...}`) before treating a token as a path,
  and leaves a directory that merely spells such a word alone.
- **Command syntax inside a backticked acceptance command is no longer read as a file.** A shell
  assignment prefix (`D=docs/evidence/note.md`) and a jq or JSON field reference (`.author`,
  `.source_sha`) were counted as root files or extra components, so `bead_breadth` failed on beads
  whose real product footprint sat at the limit. A token containing `=` is now rejected as a path,
  and a bare `.name` token counts only when it names a known root dotfile (`.gitignore`,
  `.gitattributes`, `.editorconfig`, `.npmrc`, `.nvmrc`, `.env`).

Bead: ompkit-1ra0d.254
