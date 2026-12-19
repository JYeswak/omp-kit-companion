### Added
- **`omp-kit frontend check` now runs a `headline` check on every built HTML page.**
  A published `<h1>` is a claim the body pays off: the gate fails the build when the
  headline is a question or a leading interrogative, names a device, browser or vendor,
  carries no verb of consequence, falls outside 12-110 characters, is a single phrase
  without a turn, or the page does not have exactly one `<h1>`. The check ports the
  site's `check_headline.py` predicates and boundary cases, including the 200 KB
  near-miss timing budget; the frontend selftest covers the rejected pair, their
  replacements and every boundary. `frontend-foundations` names the *anecdote as
  headline* negative pattern in `SKILL.md` and F18's verifier.

Bead: ompkit-headlinecheck1-x0f32
