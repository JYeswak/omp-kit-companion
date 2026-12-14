- PRBRANCH1's own-prefix push permit now has a planted negative: a test mutates the permit out
  of `src/fleet-guard/git.ts` and requires the shipped admission test to fail, so the assertion is
  proved load-bearing instead of assumed. The shipped suite had a control (four admitted spellings)
  and the no-AGENT_NAME refusal, but nothing that showed the permit is what makes them pass.
