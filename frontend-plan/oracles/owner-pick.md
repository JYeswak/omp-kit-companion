# Oracle: owner pick (frozen 2026-12-21)

- Joshua picks the direction; other-lab reviewers never supply the pick.
- The pick records by (picking owner), reason and date, plus the
  board_message_id carrying the owner words and the story_digest bound
  at pick time; default hold, never D1: with no owner words the pick
  stays unrecorded.
- frontend.approval.json gates publish: decision must be "approve",
  approver a non-empty owner name, storyDigest equal to the story block
  digest (src/site-publish.ts story gate).
- directions.picked must name an id from directions.rendered (2-4 unique
  ids) with by and reason (src/site-publish.ts direction gate).
- The planted fixture frontend-plan/fixtures/defective-pick.json
  records no owner words, no message id and no digest, and must fail
  the pick check.
- No build before the pick: the built direction embeds the picked
  digest, and built bytes must be newer than the recorded pick. The
  planted fixture frontend-plan/fixtures/defective-build.html embeds a
  digest different from its pick file's and must fail the binding check.
