---
status: superseded
superseded-by: docs/skillpick-final.md
---

# SKILLPICK1 — proof artifacts (index)

Superseded by `docs/skillpick-final.md`, which carries the numbers and their limits. This file
now only says where each artifact is, because the review found the numbers here contradicted the
changelog fragment: they came from two different runs (n=10 and n=20) presented as one.

All artifacts: `~/.local/state/omp-kit/skillpick/proof/` on the Studio (not committed).

| file | what it shows |
|---|---|
| g2-g3.json | offline, deterministic, exit codes checked |
| g3-rebuild.json | byte-equal rebuild, stamp matches live |
| g4-consensus.json | 144 labels, 108 relevant / 36 no-skill, kappa |
| leg-bm25.json, leg-embed.json, leg-hybrid.json | G4 leg comparison, answered-only scoring |
| shipped-bm25-consensus.json | shipped BM25 over the adjudicated set |
| g5-result.json | n=10 A/B (7/10 vs 2/10, 3,342 vs 296,487 chars) |
| g5-20-result.json | n=20 A/B (13/20 vs 3/20, 2,082 vs 296,487 chars) — governs |
| g7-honest-failure.json | exit codes 0/3/4/4/5 |
| g5-20-independent-grading.json | non-author re-grade and its ambiguity rule |
