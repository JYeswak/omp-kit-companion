### Changed

- The arc evaluation (`precursors.py --evaluate`) computes the BM25 inverse document frequency for the terms a query actually uses instead of rebuilding a whole-vocabulary table on every corpus advance. Same scores, same cohort digest: 46.0 s → 11.8 s on this repository's 987 scored defects.