# PLAN: capture to house (c2612a)

Mission plan of record. It blends three blind plans written from one kickoff
(`plans/capture-to-house/KICKOFF.md`): the lead's (Claude), GPT's (Codex) and Gemini's (Antigravity), kept in
`plans/capture-to-house/competing/`. Review rounds are in §16; where each piece came from is in §17.

This plan supersedes:
- `field/build/engine-plan.md` (stages, room pipeline);
- `property/model/NEXT-LEVEL.md` (capture and viewer direction);
- `ROOM-PLAYBOOK.md` (per-room steps).

Each gets a "superseded by" line when this plan is admitted. The engine plan's semantic contracts are kept (§3.3).

What each of those plans asked for, and whether it was carried into a bead, already built, or left as a gap, is in
`plans/capture-to-house/CARRYOVER.md` (2026-12-06). Its first row, the whole home in the first package, is bead
`7dy.22`.

## 1. Purpose, users, end state, non-goals

**Purpose.** Turn every capture of a home into a versioned, evidence-backed house record: drawings, LiDAR scans,
walkthrough videos, photos, tape, and later drone footage.
- The record holds layers of different strength: design-aligned geometry, measured local-room geometry,
  independently located geometry, certified cross-room geometry, and photoreal local-frame evidence.
- Each layer declares what it can do: measure, be a reference, be compared, be exported, be shown to the client.
- One globally registered house is an upgrade the record earns, not a prerequisite for a useful product.

The record contracts are the same for every room, visit and house; capture recipes vary by room class (§8). Each
room is easier than the last.

**Users and what each must be able to do.**
1. **Client.** Opens one offline link on a phone or laptop and sees the whole home.
   - It is measured where storage work is paid for, with design context elsewhere and filmed rooms as local
     evidence.
   - It is honest about what is not captured or not placed, and says why.
   - The client never sees a person, a private photo, a screen, a paper, a label, or anything that names them.
2. **Organizers and designers.**
   - Plan storage from an order packet (`house order packet --room`) listing exactly which features may be
     ordered from, with uncertainty and the verification measurements still needed.
   - Measure point to point, with each number's accuracy and source shown.
   - Compare visits that share a frame, as a change timeline.
3. **Capture operator.**
   - Takes a capture ticket on site (`house capture plan`).
   - Learns before leaving whether the capture is usable: `house capture check` reports geometry, metric, privacy
     and registration readiness separately, with a PASS / RETRY / DESIGN_ONLY summary and the next actions.
4. **Agents.**
   - Run one command per capture and read a receipt for each stage.
   - Ask why something was accepted or refused.
   - Never improvise a script.
   - A different agent closes each piece of work.

**End state for c2612a.**
- **Frames.** `DESIGN_FRAME` is A2 in inches: origin at the middle of the front-door sill, +X sheet right,
  +Y sheet up, +Z up. It is defined in git and marked as design-backed.
  - `SURVEY_FRAME` is independently measured property coordinates. It supersedes `DESIGN_FRAME` only once a
    cross-room metric anchor network exists (taped chains, overlapping scans, posed captures).
  - **Frame graph**, defined now: `DESIGN_FRAME/<rev>`, `SURVEY_FRAME/<rev>`, `LEVEL_FRAME/<level>/<rev>`,
    `ROOM_FRAME/<room>/<rev>`, `PIECE_FRAME/<piece>/<rev>`. `SURVEY_FRAME` starts with status `UNBOUND`, but its
    axes, handedness, units and vertical datum are fixed now. Level stacking is an explicit `LEVEL_TIE` record.
  - No stored transform uses a generic "house" frame; the literals `house frame` and `house_transform` are refused
    in new records. Transforms are `T_design_<piece>` or `T_survey_<piece>` (and room or level equivalents), each
    naming source and target frame revisions. A transform into `DESIGN_FRAME` is never used for an as-built
    cross-room measurement.
  - Plan-version, scan-to-plan and floor-stacking offsets are records, never constants in tool code. Today
    `scan_mesh.py` hard-codes the v5→v8 offset `FRAME_OFFSET = (2.3, -6.9)`.
  - Every placement reports two things separately: its residual against its reference, and the reference's own
    uncertainty, both as uncertainty objects (§3.3).
- **Scans.** Every LiDAR scan (closet Dec 3, closet Dec 4, kitchen Dec 4, future ones) has a registration record
  with evidence, provenance, observability, uncertainty and a verdict. Re-registering the closet scans with
  evidence is M3; that is Joshua's ask.
- **Walks.** Every walk piece is either placed with the verdict its evidence supports, or shown as not placed with
  the reason and a retry condition. Joshua's "one registration tool for any walk piece against any scan" is the
  research adapters `walk-to-scan` and `splat-to-scan` (§4.0).
- **Product v1 is an evidence-backed organizer record:** measured storage geometry where the evidence supports
  ordering, design context elsewhere, local-frame evidence where placement is unresolved, and explicit gaps with
  next-capture actions.
- **Photoreal** is an evidence-earned upgrade. A filmed room does not need a globally placed splat to ship. A
  privacy-approved splat may ship as local evidence, never looking globally placed. A registered splat appears in
  the house only through a qualified adapter. A splat never replaces the measured layer.
- **Coverage.** Per layer, with room summaries projected from layer records (§2.6). It drives the next-visit plan.
- **Kitchen and closet** reach the highest verdict their independent evidence justifies. Otherwise they ship as
  DESIGN_ALIGNED, LOCATED or CONSISTENT, with the exact missing evidence and the retry capture.
- **Exterior, roof and site** come from drone footage when it is flown; until then their capture coverage is
  `NONE`.
- **Reproducibility** (§3.4). The product rebuilds from a clean checkout plus the private artifact store. Deleting
  `work/` loses nothing.

**End state for the process.**
- `house capture <id>` builds and verifies local artifacts, writing output manifests and receipts.
- `house package --profile` compiles an audience-specific offline bundle.
- `house deliver` is a separate, explicitly armed external copy with its own receipt. It is never part of a green
  build.
- Nothing enters a view, package or export except through the eligibility function (§2.5), applied both when a
  profile is compiled and at runtime.
- Registration adapters are admitted only after the hermetic suite (§5).
- The method is written into a skill.

**Primary path.** Capture-side fixes remove the registration problem:
- same-session ARKit poses;
- raw scan exports with frame poses;
- scale bars and taped chains;
- loop-closing walks.

The production path for new rooms is:
1. a same-session or raw metric-pose capture;
2. `house capture check`;
3. scan or pose registration;
4. independent controls;
5. composition.

Unposed-video registration serves existing data and gaps. NE-3 and NE-4 already show that the closet walk lacks
observability, so `walk-to-scan` and `splat-to-scan` are research adapters:
- they run only when called explicitly (`house register --adapter`), outside the default capture DAG;
- their results are capped at CONSISTENT, which means Evidence-only, until a real independent walk case (IND)
  passes (§12);
- `walk-to-design` stays capped at DESIGN_ALIGNED (§4.9).

**Non-goals.**
- Hosted delivery: the Cloudflare release in `field/build/publish-plan.md` stays parked until Joshua approves
  publishing.
- Our own neural training.
