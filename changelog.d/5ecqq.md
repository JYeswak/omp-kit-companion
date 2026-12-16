- A release cut while an agent uses `omp-kit scratch` no longer ends PARTIAL. The install postcheck counted
  the kit's own scratch registry (`state/omp-kit/scratch-roots/<64-hex>`) as a foreign operator change,
  because the release-side live-writer class (`RELREMEDY_LIVE_WRITER`) listed six writers and not that
  one. Any cut during normal agent activity therefore reported the kit's own write as foreign and needed
  a hand reconcile. The class now includes exactly `scratch-roots/<64-hex>`. It stays narrow: a look-alike
  that is not a 64-hex registry entry, a nested path under that directory, and any other foreign file are
  still refused, and `release-local-install.test.ts` pins both the classification and those refusals.
