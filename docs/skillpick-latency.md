---
status: superseded
superseded-by: docs/skillpick-final.md
---

# The 50 ms sentence: what a cache can and cannot buy

> **SUPERSEDED 2026-12-10.** This note predates the independent review. Its G4 verdict and its
> hybrid-live conclusions are wrong: see `docs/skillpick-final.md` (one record). The embedding
> leg is deleted and the shipped ranker is BM25-only.

Measured 2026-12-10, `index-hybrid` (19,246 sections, dim 768), 20 real tasks from the eval pool,
one long-lived process (a resident server, draft in the `serve.py` branch), warm SQLite pages.

## Per-query cost, warm

| component | ms |
|---|---:|
| BM25 probe + term-coverage scan | 9.0 – 11.6 |
| embedding of the query (ollama, loopback, nomic-embed-text) | **71 – 158** |
| matmul over 19,246 × 768 | 1.0 – 2.4 |
| freshness walk (1,025 SKILL.md, stat only) | **194 – 271** |

## End to end, n = 20

| configuration | p50 | p95 |
|---|---:|---:|
| hybrid, fingerprint TTL 0 (walk every query) | 506 ms | 882 ms |
| hybrid, fingerprint TTL 5 s | 191 ms | 347 ms |
| BM25-only, fingerprint TTL 5 s | **62 ms** | 148 ms |

## Conclusion

**A cache is necessary but not sufficient.** Caching the freshness fingerprint removes the
194–271 ms walk; what remains is the query embedding at 71–158 ms, which no cache can remove for
a *first-seen* query and which a query-text cache only removes for repeats. So:

- the 50 ms sentence is **reachable for the lexically answered path** (62 ms p50 measured, with a
  5 s fingerprint TTL and a long-lived process);
- it is **not reachable for a fresh hybrid query** with a 137M-parameter embedder behind
  localhost:94 — the embedder call alone is over budget;
- it is reachable for hybrid *repeats* (query-text cache) or with an in-process embedder
  (no HTTP, no tokenisation round trip), neither of which exists today.

Two honest options, needing a decision from whoever owns the sentence:

1. Keep the sentence and change the product: BM25-only answers the common case at 62 ms, and the
   embedding leg becomes an opt-in `--hybrid` that documents its own latency.
2. Keep hybrid and correct the sentence to a measured bound (p95 ≤ 400 ms warm, first call
   unbounded by the model load).

What I will not do is put a result cache in front of hybrid and claim 50 ms: it would satisfy the
sentence on repeats only, and the definition says "a fresh worker on a fresh task".