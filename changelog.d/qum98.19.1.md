### Changed
- Plugin relink takes one terminal snapshot per profile instead of two. The postcheck now judges the fresh postimage the receipt already records, so a 24-profile relink launches 48 fewer `omp plugin list` and `omp config get` pairs. Every plan check, lock and policy validation, undo boundary and postimage boundary is unchanged.
