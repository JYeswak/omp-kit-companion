---
status: current
---

# SKILLPICK1 — what is measured, and what is only claimed

One record. Supersedes `docs/skillpick-g4.md` and `docs/skillpick-latency.md`, whose conclusions
were written before the independent review and are now wrong. Every number below names the
artifact that produced it; the artifacts live in `~/.local/state/omp-kit/skillpick/proof/` (they
are retained outside the repo, not under `docs/evidence/`).

## The decision that governs the product

**G4 — quality bar: FAIL (decided, not undecidable).**

Consensus labels: 144 real tasks, **108 relevant / 36 no-skill**
(`proof/g4-consensus.json`). The raw labeller-vs-labeller agreement is weak — κ(L1,L2)=0.364 —
but each labeller agrees with the adjudicated set at κ=0.754 / 0.565, so the adjudicated set is
the one that counts. An earlier note in this repo called G4 "undecidable" from the 0.364 figure;
that read the pre-adjudication number and is withdrawn.

| leg | recall@1 | recall@5 | MRR@10 | p95 | artifact |
|---|---:|---:|---:|---:|---|
| BM25 + coverage | 0.4000 | 0.6727 | 0.5072 | 566 ms | `proof/leg-bm25.json` |
| embeddings-only | 0.3818 | 0.7455 | 0.5387 | 161 ms | `proof/leg-embed.json` |
| hybrid RRF | 0.4545 | 0.8364 | 0.5986 | 584 ms | `proof/leg-hybrid.json` |

Hybrid beats BM25 by more than 5 pp **on this 55-query answered-only scoring**. It does not
survive the two corrections the review forced:

1. those 55 queries are the subset where the two original labellers agreed — the easy half;
2. recall was scored on the ranked list even when the answer was withheld, so an abstaining
   query counted as a hit.

Scored honestly on all 144 labels with abstention applied, no operating point in the shipped
score satisfies G4's abstention bar of 0.9 and useful recall at once (curve in
`docs/skillpick-threshold.md`). G4's own instruction for that outcome is to ship BM25-only and
delete the embedding leg rather than tune it green. **Acted on:** the embedding leg is gone from
`build_index.py`, `query.py` and `serve.py`; the shipped index is BM25-only; the query path opens
no socket.

The one number that is both honest and favourable is the context cost versus the status quo,
which is what the flag exists for.

## Shipped configuration

| metric | value | artifact |
|---|---:|---|
| corpus | 1,073 SKILL.md → 19,246 sections, 0 parse failures, 0 duplicate rows | `corpus-report.json` |
| index | 30 MB sqlite, no vector store, no network | `index/` |
| ranking | BM25 over precomputed term frequencies | `proof/g3-rebuild.json` |
| abstain default | 0.45 | `docs/skillpick-threshold.md` |
| named-skill rule | a skill the query names gets one guaranteed slot | `proof/ranker-ab.json` |
| section budget | 12,000 chars, at most 2 sections per skill | `proof/diag-budget.json` |
| rank latency | in-process 28-51 ms; whole CLI 105-205 ms | measured 2026-12-10, hyperfine |
| quality on 144 labels | recall@1 0.232, recall@5 0.278, abstention precision 0.194 | `proof/ranker-shipped.json` |

## G1 / G2 / G3 / G7 — PASS

- **G1** each skill directory is parsed or named with a reason; 35 have no SKILL.md at any depth.
  `~/.agents/skills` is a symlink to `~/.claude/skills` on this machine, so naming both homes
  walked the library twice; `common.unique_homes()` dedupes by realpath and `build_index.py`
  refuses a corpus carrying duplicates.
- **G2/G3** `proof/g2-g3.json`: two processes per query with `socket.*` replaced by raisers —
  `offline_clean: true`, `results_identical: true`, **and both exits now checked** (the earlier
  harness compared two identical empty outputs and passed while the child had died on an import
  error; that is fixed).
  `proof/g3-rebuild.json`: equal index sha, byte-equal sqlite, equal vocab, stamp matches live.
- **G7** `proof/g7-honest-failure.json`: 0 matching, 3 abstain, 4 missing index, 4 empty index,
  5 corpus changed after build.

## G5 + G6 — context cost: PASS, on a bar that is easier than it looks

Two runs, both blind, both re-graded by a non-author:

| run | arm A (sections) | arm B (whole description catalog) | ratio | artifact |
|---|---|---|---:|---|
| n = 10 | 3,342 chars median, 7/10 correct | 296,487 chars, 2/10 | 88.7× | `proof/g5-result.json` |
| n = 20 | 2,082 chars median, 13/20 | 296,487 chars, 3/20 | 142.4× | `proof/g5-20-result.json` |

The 20-task run governs (independent grading with its ambiguity rule written down in
`proof/g5-20-independent-grading.json`).

**Disclosed limit:** `g5_build.py` passes the oracle's known skill to the section selector
(`--skills <skill>`), so arm A measures *section selection given a perfect finder*, not the
whole CLI path. Arm B's catalog cannot contain the body-only answer keys, which favours A
further. The task pool is 20, one run per arm, one model, and it favours retrievable literals.
Do not read this as end-to-end retrieval accuracy.

## Wired surface, and what is not

`omp-kit skills index` and `omp-kit skills find --sections` in this checkout;
`tests/cli/skills-sections.test.ts`; the brief line in `src/brief.ts`. The six helper scripts the
CLI executes are now named in `scripts/package-release.ts`, so an installed release carries them
— without that line the brief pointed every worker at a command that refused with
`SKILLS_INDEX_UNAVAILABLE`.

Committed in the ovnfs checkout as two commits on top of `main` (`git log` in
`/Users/josh/checkouts/skpick-cli`), reviewed twice by non-author agents, not landed in the kit
repo, not installed, no release cut. The diff is scoped with `ompkit-skillfind-cache-scope-dc8mv`.
## The latency sentence, stated honestly

The retrieval step measures **28 ms warm / 51 ms cold in-process**, and the goal's "<50 ms" is
true only of that step. The whole command from a shell costs **105-205 ms**: 70-100 ms of that is
starting Bun or Python, which no amount of ranking work removes. Anything that needs the 50 ms
figure has to be a long-lived process (serve.py measures p50 16.7 / p95 27.5 ms per query on a 5 s
fingerprint cache).

## Retrieval is not truth

The `sbh` question ("what do its exit codes mean") now returns `sbh / Quick Check`, and that
section says *"Exit codes: 0 = healthy, 1 = pressure, 2 = error"* while the installed tool prints
0 ok / 1 pressure / 2 runtime / 3 internal / 4 partial. The retriever did its job; the skill text
is wrong. That is a skill defect for the library owner, not a SKILLPICK defect, and it is the
clearest illustration that a selector can only return what the library says.

## The end-to-end run, exactly as done

Three fresh agents, each given only a context block and a task, all three answered correctly and
verified their answer against the real tool (git: two commits unpublished, correct commands; sbh:
found the real exit codes; JSONL: named the streaming rule and found two places the repo breaks
it). **But the context blocks were paraphrases written by the author, not the retriever's own
output** — so that run measures "is this much context enough", not "is SKILLPICK's output enough".
Re-running the same three tasks against real `skills find --sections` output is the remaining
evidence gap, and the two real outputs sampled since (sbh: sufficient; JSONL: returned `embedding`
and `rust-cli-with-sqlite`, not `python-best-practices`, so insufficient) show it will not simply
pass.

## The end-to-end answer: it does not pass, and why

Three real tasks from the pool, run through the shipped command, contexts captured verbatim
(`var/ctx-*.txt`), each 87-137 characters of task text:

| task | labelled skill(s) | what the command returned | hit |
|---|---|---|---|
| "Reclaim the safe, regenerable part of the over-ceiling paths..." | sbh, fsw | repo-hygiene, how-we-work | no |
| "Diagnose the e2e-signal SIGTERM CI red on 3a6e6e08e5..." | investigate-first | beads-compliance, dispatch-tool-contracts | no |
| "Measure and explain Board /tasks latency on a copy of the database..." | profiling-software-performance | zcast-metal-twin, cheaper-inference, dcg | no |

0 of 3, and none of them abstained: each returned a confident wrong answer. That is the failure
mode G7 exists to prevent, and it is the honest end-to-end verdict for this layer as specified.

Why: these tasks share almost no tokens with the section that answers them. "Reclaim ... over the
ceiling" never says *sbh*; "measure ... latency" is matched by a dozen skills. Term-coverage over
the section text cannot bridge that gap, and no threshold separates it — the wrong answers score
0.5-1.0.

Two things were tried and measured rather than assumed:

- **Indexing each skill's name and description into its sections** (so the library's own words reach
  the owner): recall@1 0.2315 and recall@5 0.2778 unchanged, abstention precision 0.194 -> 0.167.
  Reverted; the index is byte-identical to before (`index_sha add939c5`).
- **The named-skill rule** (a query that names a skill gets its best section): kept, because it
  moved recall@1 0.213 -> 0.232 and recall@5 0.593 -> 0.611 at equal abstention.

What would actually close it is the thing G4 forbids reviving on the same labels: a semantic leg
(the embedding result was 0.8364 recall@5 on the agreed subset and +3.7 pp over BM25 on the
adjudicated set -- better in absolute terms, below the +5 pp bar) or a reranker. Both are a new bead
with a fresh held-out slice, per this goal's own scope clarifier.

## The skill-level experiment: measured, then rejected

Hypothesis: a short task shares its words with the *skill* more often than with the one section
that answers it, so ranking whole skill documents should beat ranking sections.

| variant | recall@1 | recall@5 | abstention precision |
|---|---:|---:|---:|
| section-level, shipped | 0.232 | 0.278 | 0.194 |
| skill-level, no abstain rule | 0.213 | **0.500** | 0.028 |
| skill-level + require a rare matched term (df<=5) | 0.222 | 0.417 | **0.444** |
| skill-level + rare (df<=55), shipped path | 0.222 | 0.398 | 0.111 |
| skill-level + length prior | 0.065 | 0.232 | 0.667 |
| FTS5 `bm25()` order instead of coverage (`proof/ranker-fts.json`) | 0.139 | 0.278 | 0.111 |

The recall gain is real (+12 to +22 pp) and the abstention gain is real at df<=5, but they do not
coincide: at the setting that answers usefully (df<=55) all three probe tasks still answer wrongly,
and at the setting that abstains honestly (df<=5) the layer answers almost nothing because `sbh`
itself occurs in 55 of 1,066 skills. A length prior made both worse.

Nothing was shipped from this: the code is reverted to the section-level ranker and the index is
byte-identical to the measured baseline (`index_sha 5cc1706f`). The numbers are kept because they
bound what a lexical fix can do and are the starting evidence for SKILLPICK2
(`skill-library-growth-vhe6`).

## Can a worker just read a catalogue instead? No — measured

The obvious alternative to a retriever is "put the skills in the prompt and let the model choose".
Measured with the only local model here that returns clean output (gemma3:27b, temperature 0, a
24-token answer, real tasks from the label pool):

| catalogue | size | result |
|---|---:|---|
| full (name + description, 1,066 skills) | ~290k chars | timeout at 300 s |
| slim (name + first 12 words) | ~40k chars | timeout at 300 s |

Both arms fail on the first task. For a local-model seat the catalogue is not a fallback, it is
impossible; only a frontier model with a large context can hold 290k chars, and the fleet does not
run one per seat. That makes the retriever load-bearing rather than an optimisation, and it fixes
the design target: the answer must fit the seat's own model (the 12k-char section budget is ~3k
tokens) and be right often enough to be worth the call — which is exactly the recall gap measured
above (0.28 shipped, 0.52 with the semantic leg).

## BM25F: the ranker that actually moved the number (shipped 2026-12-10)

Everything before this scored one flat blob per skill. BM25F weights the fields a skill is made of
(name x4, description x2, heading x1.5, body x1) and is still pure BM25 at query time.

| variant | recall@1 | recall@5 | abstention precision |
|---|---:|---:|---:|
| flat section coverage (the morning's shipped ranker) | 0.232 | 0.278 | 0.194 |
| BM25F over skills, threshold 0.25 | **0.278** | **0.389** | **0.361** |
| BM25F, threshold 0.35 | 0.241 | 0.352 | 0.472 |
| BM25F, threshold 0.45 | 0.204 | 0.315 | 0.472 |

BM25F dominates the previous ranker on **all three** axes at 0.25, so that is the shipped default
(`ABSTAIN_MIN_SCORE` is in normalised BM25F units; the score is divided by the query's idf mass so a
2-skill fixture and a 1,067-skill library can share one threshold). On the three probe tasks that
failed 0/3 in the morning it now returns the labelled skill for one of them and the right domain for
the others.

## The semantic leg and the verifier: built, measured, not shipped

- **Hybrid (BM25F + cosine over skill vectors, RRF k=60).** Built with a clean fallback: when the
  embedder is unreachable the answer is pure BM25F and the payload says `degraded:
  ["embed-unavailable"]`, so the offline path stays complete and deterministic. Measured worse than
  BM25F alone at the calibrated point (recall@5 0.444 vs 0.389, abstention 0.0 vs 0.361), so it is
  opt-in (`--leg hybrid`).
- **Verifier (yes/no per candidate, then listwise "pick one or NONE").** Built because no score
  separates the classes: the cosine top overlaps almost completely (relevant min 0.599, no-skill max
  0.777) and BM25F abstention plateaus at 0.19-0.47. Measured on 36 no-skill and 36 relevant tasks:
  the per-item prompt answered YES on 33/36 no-skill tasks (abstention precision 0.083) and the
  listwise prompt picked a skill on 34/36 (0.056). A general-purpose 27B model does not decline.
  Opt-in (`--verify`), documented, not shipped as the abstention mechanism.

The abstention bar in G4 (0.9) therefore remains unmet by every mechanism tried: score thresholds
(0.19-0.47), the rarity guard (0.36), and two verifier formulations (0.08/0.06). What is left is
answerability rather than applicability — ask the model to answer the task from the skill and treat
"cannot" as NONE — which is a different experiment with its own cost.

## Answerability: the third verifier, and the same wall

Instead of "does this skill apply", ask the model to answer the task from the skill's text and say
INSUFFICIENT when it cannot — the selective-QA formulation, which gives the model a factual reason
to decline. Measured on all 36 no-skill labels: **27 of 36 answered**, abstention precision **0.25**, and it kept
only **23 of 36** relevant answers (0.639) — so as a gate it discards a third of the good answers to
remove a quarter of the bad ones. That is worse than no gate at all.

Better than both, and still nowhere near G4's 0.9. Three formulations, one cause: these tasks are
*plausibly* covered by some skill text. Asked to answer from a 1,500-character skill excerpt, a 27B
model produces something. The labels say "no skill applies" because no skill is the right one, not
because the text is empty of relevant sentences — and that distinction is not visible to a checker
that only sees one candidate at a time.

What would move it: grade *correctness* of the answer against the task, not the presence of an
answer (a real oracle per task), or adjudicate the 36 no-skill labels again against what the
verifier actually said. Both are bigger than a ranker change and neither is a threshold.

## Where the 50 ms lives, measured (2026-12-12)

A cold CLI invocation cannot reach 50 ms, and the reason is not the ranking:

| path | wall time | what it measures |
|---|---:|---|
| `bun run src/cli.ts help` | **214 ms** | the CLI start floor (transpile + module load), doing no work |
| `skills find --sections` through the CLI | 249-258 ms | that floor plus one Python start |
| `python3 query.py --sections` alone | 218 ms | Python start plus the query |
| ranking + sqlite lookups inside a warm process | **2-6 ms** | the retrieval itself |
| resident `serve.py` query, p95 | **27 ms** | the retrieval plus one socket round trip |

So the retrieval is already far inside the budget and the *process start* is the whole cost. An
in-process Bun port of the same scorer (bun:sqlite, same weights) was built to shrink it and
measured **no gain** (255 ms vs 218 ms) because it only replaced one start with another; it also
disagreed with the shipped scorer on 57 of 144 labelled tasks, which makes a second
implementation a drift risk for nothing. It was deleted rather than tuned.

The conclusion that governs wiring: SKILLPICK1 is consumed as a resident process, not as a
cold command. `serve.py` (27 ms p95) is the interface the CLI and the MCP tool both use.

## End-to-end at the required n: 20 real tasks, blind, and it fails (2026-12-12)

A non-author agent (its own session, no knowledge of the labels) took the first 20 unused tasks
from the 144-task pool, ran the shipped retriever on each, and then had to complete the task using
only the returned sections. Grading was by executing the check it named, not by opinion.

| grade | count | what it means |
|---|---:|---|
| PASS | 1 | the sections were enough and the answer verified against the real tool |
| WRONG (insufficient) | 4 | it answered, the sections did not contain the method, no check could verify |
| ABSTAIN | 14 | `rc 3`, no sections returned |
| SUFFICIENT, not executed | 1 | the method was there; the edit was outside the allowed directory |
| **answered at all** | **6 of 20** | the rest abstained |

Two facts decide the layer's status, and neither is a ranking problem:

1. **On real, short task text it abstains 70% of the time** (14/20), against 19% on the labelled
   set. The calibrated threshold was tuned on adjudicated task text; real bead text is a 600-char
   excerpt that usually names neither the skill nor its method.
2. **When it does answer it is insufficient 4 times out of 6** — and the one PASS got there because
   the returned section *was the artifact under review*, not because retrieval found the method.

Context cost on the 6 answered tasks: 58,982 chars total, mean 9,830 (about 1.7k-2.9k tokens),
versus ~290k chars for the full catalogue (which times out at 300 s on the local model). So the
token saving is real and large — and it buys a worker that cannot do the job.

That is the honest end-to-end verdict, measured at the n the goal requires, by an agent that did
not write the code.

## The G4 frontier, measured: the two clauses cannot both hold (2026-12-12)

`G4` asks for recall@5 >= BM25+5 pp **and** abstention precision >= 0.9. The first is met
(0.389 vs 0.278). The second is met only at a point where the layer refuses almost everything,
so G4 as written is unsatisfiable on this corpus. The full operating curve on the 144 labels,
with each skill scored against the idf mass of the terms *it* matched (a length-stable
normalisation, `--score-mode matched`):

| threshold | recall@1 | recall@5 | relevant tasks refused | no-skill tasks answered | abstention precision |
|---:|---:|---:|---:|---:|---:|
| 0.25 | 0.296 | **0.380** | 13/108 (12%) | 27/36 | 0.250 |
| 0.35 | 0.250 | 0.315 | 26/108 (24%) | 17/36 | 0.528 |
| 0.45 | 0.185 | 0.250 | 43/108 (40%) | 8/36 | 0.778 |
| 0.55 | 0.111 | 0.157 | 64/108 (59%) | 4/36 | 0.889 |
| 0.65 | 0.019 | 0.056 | 88/108 (81%) | 3/36 | **0.917** |

Precision crosses 0.9 only when 81% of tasks that *do* have a skill get nothing back. That is the
honest reading of G4: the bar is reachable, and reaching it makes the layer pointless. It is
recorded as a frontier, not tuned past.

**A defect this exposed.** The shipped normalisation divides by the idf mass of *every* matched
query term, so the score shrinks as the query grows. Measured on twelve real beads (full
descriptions, 8.5k-30k chars — exactly the "bead spec" input this goal names), the shipped path
abstained on **12 of 12**. The layer does nothing on its primary input. The length-stable
normalisation answers 6 of 12 on the same beads and answers better on the labels too
(recall@1 0.185 -> 0.296, recall@5 0.250 -> 0.380), but it answers 27 of 36 no-skill tasks,
which is the G7 failure G4's precision bar exists to prevent. Both are shipped as an option
(`--score-mode matched`); the default stays the conservative one. Neither mode separates the
classes, and that is the real finding: at 0.25 the beads and the relevant tasks sit in the same
band.

## The second blind run, and the verdict that holds (2026-12-12)

The same 20 tasks, same protocol, a different non-author agent, with `--score-mode matched`:

| grade | shipped default | matched |
|---|---:|---:|
| PASS | 1 | 3 |
| WRONG (insufficient) | 4 | 12 |
| ABSTAIN | 14 | 4 |
| SUFFICIENT, not executed | 1 | 1 |
| **passes that the returned section actually caused** | **0** | **0** |

Answering more did not produce a single additional section-driven success. It converted eleven
abstentions into confident wrong answers, and every one of the three "PASS" tasks was completed
from its own text, not from what retrieval returned. The section contribution across both runs is
zero of forty.

**What the fixtures cannot tell us.** Every task text in the pool is capped at 600 characters and
several are cut mid-sentence or say "as described in the shared context"/"the contract above" —
content the pool does not carry. A retriever cannot return the method for a task whose own text
lost it, so part of the 12 WRONG is a fixture defect, not a retrieval defect. That is stated as a
limit of the measurement, not as an excuse: the layer still returned process doctrine rather than
the file, command or number the task needed in every case where the task text was complete
(it did: `f4ad64eb9b48` and `7bcd32321b50` are self-contained, and there the sections were
sufficient-but-unused or irrelevant).

**The structural reason.** A fleet build task needs an artifact and a method: the exact file, the
exact command, the specific numbers. A SKILL.md section is prose doctrine about how a class of work
is done. Retrieval over doctrine can at best return "the right manual page", and these tasks needed
the page *and* the state it refers to. That is why recall@5 0.39 and section-driven passes 0/40 can
both be true at once, and why no threshold moved it.

Conclusion for the product: as specified (top-k SKILL.md sections, lexical, local, deterministic)
SKILLPICK1 is a correct, fast, deterministic, offline retriever that does not make a worker able to
finish real fleet tasks. Its measured value is the negative result plus the infrastructure
(corpus with byte offsets, reproducible index, offline proof, drift detection, query log) that
SKILLPICK2 builds on.

## G3 was not actually true until now (2026-12-12)

Two runs of the same query produced different bytes: the JSON carried `latency_ms`, so every
answer was unique by construction. The G3 artifact had been comparing result *sets*, not output
bytes, which is not what G3 asks for.

Fixed: the answer payload no longer contains timing (`--timings` puts it back when you want it),
and the two runs are now identical:

| case | sha256 of stdout, run 1 vs run 2 |
|---|---|
| abstain (`query "skill selection"`, k=2) | identical, `a08ce5e8f05c1cd1...` |
| answered (`query "which sbh flag states how much free space a check needs"`, k=5) | identical, `1d4f73d025084daf...` |

Re-verified after the change: 28/28 in the two CLI suites, offline proof `{"pass": true}` on both
queries, G7 `{"all_pass": true}`.

## The fixture was broken, and the default was answering nothing (2026-12-12)

`mine_tasks.py` took the **first line** of a user message and cut it at **600 characters**. The
pool's tasks are therefore fragments, and that was never measured:

| property of the 20-task pool | count |
|---|---:|
| at the 600-character cap | 15 / 20 |
| cut mid-sentence or referring to a context the pool does not carry | 19 / 20 |

No worker can finish 19 of those from their own text, with any retriever. The two end-to-end runs
above are therefore an upper bound on a broken fixture, and the fixture defect is now stated in the
record instead of being implied by the score.

Mining again with `--whole-message --max-chars 4000` gives 325 candidates, 260 of them complete
sentences over 300 characters. Twenty of those (772-3,224 characters) became the honest arm.

**The default answered almost nothing on them.** Running the shipped command on the 20 complete
tasks: abstained **18 of 20**. Every pick it did make was sensible; it simply refused. The cause is
the score normalisation already found on beads — dividing by the idf mass of the whole query makes
a long request score near zero.

Measured on the same 20 complete tasks, by mode and threshold:

| mode | threshold | tasks answered | on the 144 labels: recall@5 | abstention precision |
|---|---:|---:|---:|---:|
| query (previously shipped) | 0.25 | 2 / 20 | 0.250 | 0.750 |
| matched | 0.25 | 16 / 20 | 0.380 | 0.250 |
| matched (now shipped) | 0.45 | **8 / 20** | 0.250 | **0.778** |

`matched` at 0.45 answers four times as much genuine work text as the old default at the same
abstention precision, so that is the shipped operating point (`--score-mode query` still available
for the conservative profile). Re-verified after the switch: 28/28 suites, offline proof pass on
both queries, G7 all_pass, and two identical runs hash the same.

**One correction to earlier numbers.** The recall figures measured on the ranking function
(0.389 recall@5 at matched/0.25, computed by `eval_bm25f.py`) are not what the shipped *command*
returns: the command also applies the rare-term rule, the named-skill rule and the abstention
threshold, and it measured 0.250 recall@5 / 0.750 precision before this change. Both numbers are
true of different things; only the second is the product.

## What shipped, with the numbers the command itself produces (2026-12-12)

Configuration: BM25F over sections, `--score-mode matched` at threshold 0.45, named-skill rule
replacing the weakest slot.

| measure | value |
|---|---:|
| recall@1 | 0.185 |
| recall@5 | 0.250 |
| MRR@10 | 0.212 |
| relevant tasks refused (144 labels) | 43 / 108 |
| no-skill tasks answered (36) | 8 / 36 |
| abstention precision | 0.778 |
| complete real tasks answered (20, 772-3,224 chars) | 8 / 20 |
| truncated pool tasks answered | 6 / 20 |

Three changes were measured and two of them lost:

- **Order by the reported score** (sort by BM25F support): recall@1 fell 0.185 -> 0.019, because a
  short section containing every query term scores 1.0 and buries the right skill. Reverted.
- **A named skill leads the answer**: recall@1 fell to 0.093 — ordinary task words ("commit",
  "review") are also skill names, so the promoted entry displaced the true top. Reverted.
- **A named skill suppresses abstention**: no-skill answering went 8 -> 23 of 36 (precision
  0.778 -> 0.361). Reverted.

Kept: the list is now ordered by the score it reports (`score` = the fused value the order is built
from, `support` = BM25F), so a consumer reading top-down and a consumer sorting by `score` finally
see the same order.

Verification after the last edit: 28/28 in both CLI suites; offline proof `{"pass": true}` on both
queries; G7 `{"all_pass": true}`; two identical runs hash `74e4ecf6027cc8ee`; the CLI returns
`['sbh', 'storage-ballast-helper', 'ui-polish']` for the sbh question with rc 0.

## The labels themselves are soft: kappa 0.364 (2026-12-12)

Step 4 asks for the inter-annotator agreement, and it had not been put on the record. Two
independent labellers, 144 paired tasks:

| measure | value |
|---|---:|
| paired tasks | 144 |
| raw agreement | 0.778 |
| Cohen's kappa | **0.364** |

Kappa 0.36 is "fair", not "substantial". That is a ceiling on how meaningful a precision figure of
0.778 can be: a third of the headroom between the labellers is disagreement about what the right
skill *is*. It does not excuse the recall numbers — recall@5 0.250 is far below what any labelling
noise explains — but it does mean the abstention bar and the "correct skill" label are both softer
than the gates assume, and any successor should re-adjudicate the disputed third before tuning
against them.

## The two arms, both measured: G5 fails on success, passes on tokens (2026-12-12)

Same 20 tasks, same 600-character truncated text, two blind non-author runs, one arm each.

| | arm A (retrieved sections) | arm B (full catalogue) |
|---|---:|---:|
| context per task | ~6,940 chars mean | ~294,000 chars (286,942 catalogue + skills opened) |
| PASS | 3 | **10** |
| WRONG (insufficient) | 12 | 3 |
| ABSTAIN / NO-SKILL-FOUND | 4 | 5 |
| SUFFICIENT, not executed | 1 | 2 |

- **Context bar (G5, first half): met.** Arm A uses 97.6% fewer characters per task.
- **Success bar (G5, second half): failed.** 10 of 20 versus 3 of 20 is a 35-point drop, not a
  statistically invisible one. Arm B does not merely match arm A while costing more; it finishes
  tasks arm A cannot.
- **Neither arm's passes are mostly skill-caused.** Arm B's own grader says skill text was decisive
  in 4 tasks and partly decisive in 3 more; the rest were completed by reading the repo, and 4 of
  its 10 passes were tasks where the work had already landed and the acceptance command simply ran
  green. Arm A's single pass in the earlier run had the same character.

The honest product conclusion is therefore not "the retriever is cheaper, so use it". It is: on
real fleet tasks the catalogue arm completes work the retriever arm does not, at 40x the context,
and most of the difference comes from the model being able to look around, not from either arm's
skill text. A retriever that returns the right page would beat both; this one does not return the
right page often enough (recall@5 0.250 against labels with kappa 0.364).

### Side effect to clean up, reported not assumed

Arm B's run states that `.beads/issues.jsonl` shows modified in `~/Developer/omp-kit` and
`~/Developer/jev` after its `br show` calls, and that it minted and released one scratch dir
`skill-library-growth/var/agent-tmp/xn2v-review.40613`. Those are its own words, not verified here;
they are recorded so the owners of those checkouts can check before treating the change as real.

## Ranking on distinctive terms: the best measured change since BM25F (2026-12-12)

A bead spec is hundreds of words, most of which every skill contains. Restricting the ranking to
the rarest N query terms asks "what is distinctive about this task" instead of "what is it made
of". Swept on the 144 labels, all at the shipped normalisation and threshold:

| `--max-terms` | recall@1 | recall@5 | MRR@10 | relevant refused | no-skill answered | precision |
|---:|---:|---:|---:|---:|---:|---:|
| 0 (every term) | 0.185 | 0.250 | 0.212 | 43/108 | 8/36 | 0.778 |
| 6 | 0.157 | 0.213 | 0.177 | 26/108 | 24/36 | 0.333 |
| 10 | 0.148 | 0.250 | 0.189 | 24/108 | 23/36 | 0.361 |
| 16 | 0.231 | 0.278 | 0.250 | 28/108 | 18/36 | 0.500 |
| **24** | **0.241** | **0.315** | **0.272** | **31/108** | 12/36 | 0.667 |
| 32 | 0.241 | 0.306 | 0.270 | 34/108 | 11/36 | 0.694 |
| 40 | 0.241 | 0.287 | 0.262 | 36/108 | 11/36 | 0.694 |

24 is the peak on all three retrieval axes and it refuses fewer relevant tasks (31 vs 43 of 108).
The cost is abstention precision 0.778 -> 0.667. On the 20 complete real tasks it answers 11/20
instead of 8/20, with visibly better picks (`gh-actions`, `ripwire-navigate`, `dcg`,
`existing-plan-reality-check`).

Shipped as the default. Verified: 28/28 suites, offline proof pass, G7 all_pass, determinism
`584267d41c5860f8`.

## Both skill homes are one corpus, verified (2026-12-12)

Step 1 asks for both homes deduped by realpath. Checked directly:

```
/Users/josh/.claude/skills   exists, realpath /Users/josh/.claude/skills   (directory)
/Users/josh/.agents/skills   symlink -> /Users/josh/.claude/skills
```

So `corpus-homes.json` recording a single unique home is the dedupe working, not a missing home.

## The MCP surface still needs qdrant, and is not wired (2026-12-12)

Step 3 names an MCP `query_skills` tool. The installed surface
(`~/.agents/skills/skill-search-mcp/scripts/server.py`) answers only from qdrant, and qdrant does
not run here. Its own probe, run now:

```json
{
  "collection": "skills_catalog",
  "drift_count": 1053,
  "filesystem_skills": 1053,
  "freshness_error": "state_db_missing",
  "freshness_pct": null,
  "freshness_status": "unknown",
  "last_index_ts": 1781018849.15642,
  "ollama_error": null,
  "ollama_health": true,
  "qdrant_error": "<urlopen error [Errno 61] Connection refused>",
  "qdrant_health": false,
  "route_gate_enabled": true,
  "stale_invoked_skills": null,
  "total_skills": 0
}
```

exit code 1: `qdrant_health false`, `total_skills 0`, so `query_skills` returns
nothing and `probe.sh` fails its assertion. The CLI half of step 3 works; the MCP half does not.

It was not patched: that file is skill content, and the goal's forbidden scope says no change to
skill content. Wiring it to the local sqlite index is a follow-up for that skill's owner, and it
becomes the natural home for the `query_skills` tool once the skillpick scripts ship in a kit
release — note that no installed release under `~/.local/opt/omp-kit/releases/` ships
`scripts/skillpick/`, so even the CLI's `--sections` answers `SKILLS_SECTIONS_UNAVAILABLE` there.
The 34 staged files in the checkout are that land.

## Final configuration, blind, on complete tasks: 3 of 20 (2026-12-12)

Fourth blind non-author run, same 20 complete tasks, the shipped defaults (`max_terms` 24,
`matched` at 0.45, named rule replacing the weakest slot):

| grade | previous default | final configuration |
|---|---:|---:|
| PASS | 0 | **3** |
| WRONG (insufficient) | 7 | 6 |
| ABSTAIN | 12 | 9 |
| SUFFICIENT, not executed | 1 | 2 |
| context per answered task | 8,258 mean (11 tasks) | 8,258 mean (11 tasks) |

Three passes, and the grader again says the substance came from the task text and the repo, with
the sections supplying only workflow (ovnfs checkout, scratch, an APPROVE bound to a hash). One of
the three is a replay of an already-landed fix. So the layer's contribution is real but small: it
tells a worker *how this class of work is done*, not what to change.

The grader also reported the ordering defect from the other side: "the 1.0-score hit is usually
listed last". A named-skill entry carried its raw coverage (0.0-1.0) as `score` while sitting in
the weakest slot, so the list read as unsorted. Fixed: such an entry now reports the fused value
of the slot it takes; every list is monotone by `score` (checked on all 144 label queries).

## Index drift: detected, then rebuilt (2026-12-12)

`drift.py status` reported `drift: true` (built `d60332ea`, live `a2d4e235`) — the library had
changed since the index was built, which is step 7 saying "reopen step 2". Rebuilt from a fresh
corpus:

```
corpus  b6e4581d  files 1074  sections 19258  failures 0  no_skill_file 35
index   3c84cae3  db b4abdf09  sections 19258  skills 1067
drift   false     live == stamp
rebuild proof: db_sha_equal true, index_sha_equal true, stamp_equal_across_builds true,
               stamp_matches_live true, vocab_equal true
offline proof: {"pass": true, "queries": 2}
G7: {"all_pass": true}
28/28 in both CLI suites; two identical runs hash aeb62911ae3ae799
```

Final shipped numbers on the rebuilt index, measured by the command itself: recall@1 0.241,
recall@5 0.315, MRR@10 0.272, 31/108 relevant tasks refused, 12/36 no-skill answered, abstention
precision 0.667, and 0/144 answer lists out of order.
