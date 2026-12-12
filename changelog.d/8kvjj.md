### Changed

- The arc evaluation (`precursors.py --evaluate`) computes the BM25 inverse document frequency for the terms a query actually uses instead of rebuilding a whole-vocabulary table on every corpus advance, and builds the whole-corpus index only for `--explain`, which is the one verb that reads it. Same scores, same cohort digest, same bytes twice: **50.81 s → 4.09 s** on this repository's 988 defects (896 scored).
- The path leg now votes by how rare each named path is. On this repository's 656 path-naming defects it lifts the production hybrid from recall@1/5/10 0.076/0.211/0.285 (MRR 0.132) to 0.082/0.225/0.309 (MRR 0.144); an unweighted plant reproduces the old numbers exactly.
