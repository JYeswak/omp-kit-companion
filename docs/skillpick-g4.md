---
status: superseded
superseded-by: docs/skillpick-final.md
---

# SKILLPICK1 — G4 decided, with the fourth baseline

> **SUPERSEDED 2026-12-10.** This note predates the independent review. Its G4 verdict and its
> hybrid-live conclusions are wrong: see `docs/skillpick-final.md` (one record). The embedding
> leg is deleted and the shipped ranker is BM25-only.

Computed 2026-12-10 on the 70 agreed tasks (55 relevant, 15 no-skill) out of 144 mined. All
four legs run through the same code (`scripts/skillpick/cosine_sweep.py` imports `query.py`'s
BM25 and fusion rather than re-implementing them), on the same index
(`index-hybrid`, 19,246 sections, embedder `nomic-embed-text`, dim 768).

| leg | recall@1 | recall@5 | MRR@10 | abstention precision | p95 |
|---|---:|---:|---:|---:|---:|
| BM25 + term coverage | 0.4000 | 0.6727 | 0.5072 | 1.000 (15/15) | 566 ms |
| embeddings-only | 0.3818 | 0.7455 | 0.5387 | 1.000 (15/15) | 161 ms |
| **hybrid (RRF, k=60)** | **0.4545** | **0.8364** | **0.5986** | **0.933 (14/15)** | 584 ms |
| shipped `omp-kit skills find` (skill-level, for reference) | 0.3818 | 0.7091 | 0.5100 | 0.467 | 539 ms |

## G4

- **hybrid recall@5 ≥ BM25-only + 5 pp**: 0.8364 vs 0.6727 = **+16.4 pp** → **PASS**.
- **abstention precision ≥ 0.9** on the no-skill tasks: **0.933 (14/15)** → **PASS**.
- The fallback clause ("if hybrid fails, ship BM25-only and delete the embedding leg") does not
  fire; the embedding leg is what carries the result (embeddings-only alone beats BM25 by
  7.3 pp recall@5).

## What this does and does not settle

κ between the two labellers is still 0.364, so the *agreed subset* is the only honest
denominator: 70 of 144 tasks, 15 of the target 20 no-skill. G4 passes on that subset; it has not
been reproduced on the 74 disputed tasks, and the abstention sample is 15 rather than 20. Those
two gaps are measurement debt, not retrieval results.

Latency: hybrid p95 is 584 ms in this harness (one subprocess per query plus a cold FTS scan).
Warm in-process matmul is 2.1 ms and the term-coverage scan is ~53 ms; the 50 ms sentence in the
definition of done is reachable only with a cache in front of the cold path.

## Reproduce

```
python3 scripts/skillpick/cosine_sweep.py \
  --index ~/.local/state/omp-kit/skillpick/index-hybrid \
  --pool  ~/.local/state/omp-kit/skillpick/evidence/20261210/taskpool.jsonl \
  --labels ~/.local/state/omp-kit/skillpick/evidence/20261210/labels-L1.jsonl \
           ~/.local/state/omp-kit/skillpick/evidence/20261210/labels-L2.jsonl \
  --leg hybrid --out proof/leg-hybrid.json
```