---
status: superseded
superseded-by: docs/skillpick-final.md
---

# Abstention: the curve, and the decision it forces

Measured 2026-12-10 on the 144 adjudicated labels (108 relevant, 36 no-skill), shipped BM25
ranker, **recall counted after abstention** (an abstained query returns nothing, so it cannot
be a hit). The earlier "recall unchanged across thresholds" was wrong: it scored the ranked
list even when the answer was withheld.

| threshold | recall@5 | abstention precision |
|---:|---:|---:|
| 0.30 | 0.398 | 0.333 |
| 0.45 | 0.315 | 0.667 |
| 0.50 | 0.287 | 0.722 |
| 0.55 | 0.250 | 0.722 |
| 0.60 | 0.222 | 0.778 |
| 0.70 | 0.157 | 0.917 |
| 0.80 | 0.093 | 0.944 |

## What this means

G4 asks for abstention precision ≥ 0.9. The only thresholds that reach it (0.70, 0.80) leave
recall@5 at 0.157 and 0.093 — the layer would withhold most answers a worker needs. At a usable
recall (0.30 → 0.398) the abstention precision is 0.333, so two thirds of "nothing applies"
answers are wrong.

**No operating point satisfies both.** That is a property of the score, not of the threshold:
IDF-weighted term coverage overlaps heavily between relevant tasks and unrelated ones on this
corpus, because unrelated tasks still share words with the skill library.

## The decision

Shipped default is **0.45** (recall@5 0.315, abstention 0.667): usefulness first, with the
withholding rate stated rather than hidden. Changing it is one environment variable
(`SKILLPICK_ABSTAIN_MIN`) and one line, and the right choice depends on what a wrong "nothing
applies" costs in the conveyor versus a wrong suggestion — a product judgement I am not
entitled to settle alone.

## What would fix it rather than tune it

- A score with separation: per-term saturation and a length normalisation (BM25 proper) instead
  of raw coverage, measured on the same 144 labels.
- A second signal for the no-skill case: query terms the library's vocabulary does not contain
  at all, weighted as evidence *against* answering, rather than the current hard 2-term guard.
- Both are changes to the ranker, which G4 says must not be tuned green against the same
  labels that failed it. They belong in a new bead with a fresh held-out slice.
## The ranker rule that was measured and adopted (2026-12-10)

A query that names a skill ("which **sbh** flag...") used to rank other skills above it: generic
words like *command*, *flag* and *exit* match everywhere. The shipped rule now pulls the named
skill's sections into the candidate set and guarantees one of them in the answer.

Measured on the 144 adjudicated labels at the shipped threshold (`proof/ranker-shipped.json`,
`proof/ranker-ab.json`): naming recovery moved recall@1 0.213 -> 0.232 and recall@5 0.593 ->
0.611 with the abstention rate unchanged, and the guaranteed slot makes the *specific* case
correct even when the generic match scores higher (0.74 vs 0.35).

Section budget was the other measured limit (`proof/diag-budget.json`, 40 tasks): at 6,000
characters the labelled skill appeared in 0.21 of answers; at 12,000 characters, 0.39. The
default is now 12,000 (~3k tokens) with at most two sections per skill.

Full set with the shipped defaults: recall@1 0.232, recall@5 0.278, MRR@10 0.255, abstention
precision 0.194 (threshold 0.45). This does not meet G4 and is not presented as if it did.
