feat: frontend-foundations measures copy with a budget check

A site passed every verifier while its pages ran to 5,173 and 9,371 open words. The foundations skill now measures
copy instead of judging it (ompkit-frontendup1-swub5).

- New `scripts/copy-check.mjs`: open words per page and per section, sentence and paragraph length, repeated
  sentences of six or more words, banned phrases and forbidden punctuation, read from a `copy.budget.json`. Folded text is checked by
  the same rules but does not count as open. `--baseline <report.json>` fails when a page's open words grew since
  the last published report. It also fails when that report lacks a budget page.
- New `references/copy.budget.example.json` with the F18 defaults for general and technical readers.
- `SKILL.md` adds "Quality is measured, not judged" and a first step that picks the story and design method for the
  page type. F18 names the checker as its verifier. F23 adds a cold-reader panel with a calibrated control.
- The frontend selftest runs 17 copy cases, each a passing control or a planted defect, including folded style
  checks, unnamed sections, hidden text, inline boundaries, a run through a symlink and the baseline cases.
  `--copy-only` runs just these.
