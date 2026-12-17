### Fixed
- **Pipeline role defaults no longer park muse-builder runs at the reviewer.** The reviewer list now falls back to `cheaper-inference/deepseek-v4.1-flash` between the muse and openai-codex entries, and the verifier list leads with it: with a muse builder the distinct-lab rule used to leave only the uncredited `openai-codex/gpt-6-luna` reviewer, parking every run at `PARKED:provider-refusal`. `tests/pipeline/role-defaults.test.ts` pins a credited distinct reviewer for every builder lab and a non-openai verifier lead.

Bead: ompkit-j4wqe
