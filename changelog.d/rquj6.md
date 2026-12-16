- Every project resolves one isolation mode (`ovnfs` checkout or `shared` canonical tree) from env
  `OMP_KIT_ISOLATION`, then `.omp/isolation.toml`, else `UNSET`: `omp-kit isolation show` prints the
  mode, its source and the effective bundle; `isolation set --mode shared --apply` lands the mode
  through the target route with receipt and undo; `isolation check` reports findings, never refusals;
  `doctor --scope isolation` reports `DEGRADED` while the mode is unset.
