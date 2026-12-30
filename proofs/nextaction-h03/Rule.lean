/-!
NEXTACTION1 / H03 statement (private design/proof, not a Line build).
Real identities: scope(repo, tracker, seat, mission), opaque Board cursor(board, position),
lease(task, actor, revision), wait key(task, owner, event, revision, cursor), and Board
ready events. The model states the native settlement classification and scan boundary
required by Board #277437 and #278664/#278657.

Source obligations:
- src/board-events.ts:306,312-323 (ready/completion wake classification; cursor returned once)
- docs/plans/conveyor/PLAN_CONVEYOR_v6.md H03 (empty queue, blocked DAG, late readiness/wake)
- docs/plans/conveyor/ORACLES_CONVEYOR_v6.md P-H03
- Line S54 (one top next action; waiting names who/why/since; unknown stays unknown)
- Board #277432 dogfood mismatches, #277437 amendment task, #278657 direct scope
-/

structure Scope where
  repo : String
  tracker : String
  seat : String
  mission : String
deriving DecidableEq, Repr

structure Cursor where
  board : String
  token : String
deriving DecidableEq, Repr

structure ObservationOrder where
  board : String
  tokens : List String
deriving DecidableEq, Repr

structure Lease where
  task : String
  actor : String
  revision : Nat
deriving DecidableEq, Repr

structure WaitKey where
  task : String
  owner : String
  event : String
  revision : Nat
  cursor : Cursor
deriving DecidableEq, Repr

structure WorkItem where
  id : String
  scope : Scope
  eligible : Bool
  held : Bool
  priority : Nat
  wait : Option WaitKey := none
deriving DecidableEq, Repr

structure Evidence where
  complete : Bool
  scope : Scope
  cursor : Cursor
  tasks : List WorkItem
deriving Repr

inductive Decision
  | claim (lease : Lease)
  | waitHeld (pruned : List String)
  | listen (key : WaitKey) (reason : String)
  | unknown (reason : String)
  | exhausted
  | ownerStop
deriving DecidableEq, Repr

structure PendingEvent where
  cursor : Cursor
  task : String
  ready : Bool
deriving DecidableEq, Repr

structure ScoreState where
  scope : Scope
  cursor : Cursor
  leases : List Lease
  events : List PendingEvent
deriving Repr

def better (a b : WorkItem) : Bool :=
  a.priority < b.priority || (a.priority == b.priority && a.id < b.id)

def pickBest : List WorkItem → Option WorkItem
  | [] => none
  | t :: ts =>
    match pickBest ts with
    | none => some t
    | some b => some (if better t b then t else b)

def eligibleIn (s : Scope) (ts : List WorkItem) : List WorkItem :=
  ts.filter (fun t => decide (t.scope = s) && t.eligible && !t.held)

def heldIn (s : Scope) (ts : List WorkItem) : List WorkItem :=
  ts.filter (fun t => decide (t.scope = s) && t.held)

def firstWaitIn (s : Scope) : List WorkItem → Option (WorkItem × WaitKey)
  | [] => none
  | t :: ts =>
    if decide (t.scope = s) then
      match t.wait with
      | some k => some (t, k)
      | none => firstWaitIn s ts
    else firstWaitIn s ts

def bestEligible (ev : Evidence) : Option WorkItem :=
  pickBest (eligibleIn ev.scope ev.tasks)

def bestWait (ev : Evidence) : Option (WorkItem × WaitKey) :=
  firstWaitIn ev.scope ev.tasks

def hasHeld (ev : Evidence) : Bool :=
  !(heldIn ev.scope ev.tasks).isEmpty

def prunedHeld (ev : Evidence) : List String :=
  (heldIn ev.scope ev.tasks).map (fun t => t.id)

def listenReason (t : WorkItem) (k : WaitKey) : String :=
  t.id ++ ":" ++ k.owner ++ ":" ++ k.event ++ ":" ++ toString k.revision ++
    "@" ++ k.cursor.board ++ ":" ++ k.cursor.token

def classifyNoEligible (ev : Evidence) : Decision :=
  if hasHeld ev then Decision.waitHeld (prunedHeld ev)
  else
    match bestWait ev with
    | some (t, k) => Decision.listen k (listenReason t k)
    | none => Decision.exhausted

def classifyComplete (ev : Evidence) : Decision :=
  match bestEligible ev with
  | some t => Decision.claim { task := t.id, actor := ev.scope.seat, revision := 0 }
  | none => classifyNoEligible ev

def classify (ev : Evidence) (ownerStop : Bool) : Decision :=
  if ownerStop then Decision.ownerStop
  else if ev.complete then classifyComplete ev
  else Decision.unknown "incomplete-read"

def leaseFor (l : Lease) : List Lease → Bool
  | [] => false
  | x :: xs => (x.task == l.task) || leaseFor l xs

def claimLease (st : ScoreState) (l : Lease) : Option ScoreState :=
  if leaseFor l st.leases then none
  else some { st with leases := l :: st.leases }

def beforeToken (a b : String) : List String → Bool
  | [] => false
  | x :: xs => if x = a then xs.contains b else if x = b then false else beforeToken a b xs

def observedAtOrBefore (order : ObservationOrder) (a b : Cursor) : Bool :=
  a.board = order.board && b.board = order.board &&
    (a.token = b.token || beforeToken a.token b.token order.tokens)

def observedBefore (order : ObservationOrder) (a b : Cursor) : Bool :=
  a.board = order.board && b.board = order.board && beforeToken a.token b.token order.tokens

def applyScan (order : ObservationOrder) (st : ScoreState) (complete : Bool) (next : Cursor) (events : List PendingEvent) : ScoreState :=
  if complete && observedAtOrBefore order st.cursor next then
    { st with cursor := next, events := (st.events.filter (fun e => e.ready)) ++
      events.filter (fun e => (observedBefore order st.cursor e.cursor || observedBefore order next e.cursor) && e.ready) }
  else st

/-- No wait with eligible work. -/
theorem wait_implies_no_eligible (ev : Evidence) (ownerStop : Bool) (pruned : List String)
    (h : classify ev ownerStop = Decision.waitHeld pruned) :
    bestEligible ev = none := by
  unfold classify at h
  cases ownerStop <;> simp at h
  by_cases hc : ev.complete = true
  · simp [hc, classifyComplete, classifyNoEligible] at h
    cases hb : bestEligible ev with
    | none => rfl
    | some t => simp [hb] at h
  · simp [hc] at h

/-- A blocked owner/event task with no eligible work produces a scoped listen decision. -/
theorem blocked_task_listens (ev : Evidence) (ownerStop : Bool) (t : WorkItem) (k : WaitKey)
    (hs : ownerStop = false) (hc : ev.complete = true) (hbe : bestEligible ev = none)
    (hh : hasHeld ev = false) (hb : bestWait ev = some (t, k)) :
    classify ev ownerStop = Decision.listen k (listenReason t k) := by
  unfold classify
  simp [hs, hc, classifyComplete, hbe, classifyNoEligible, hh, hb]

/-- A complete read with an eligible task still claims it even when another scoped
    task waits on an owner/event key. -/
theorem wait_does_not_block_claim (ev : Evidence) (ownerStop : Bool) (t : WorkItem)
    (hs : ownerStop = false) (hc : ev.complete = true) (hbe : bestEligible ev = some t) :
    classify ev ownerStop = Decision.claim { task := t.id, actor := ev.scope.seat, revision := 0 } := by
  unfold classify
  simp [hs, hc, classifyComplete, hbe]

/-- Truly empty complete scopes exhaust; no wait key is invented. -/
theorem empty_scope_exhausted (ev : Evidence) (ownerStop : Bool)
    (hs : ownerStop = false) (hc : ev.complete = true) (hbe : bestEligible ev = none)
    (hh : hasHeld ev = false) (hb : bestWait ev = none) :
    classify ev ownerStop = Decision.exhausted := by
  unfold classify
  simp [hs, hc, classifyComplete, hbe, classifyNoEligible, hh, hb]

/-- No empty/claim decision on a partial read: partial read is UNKNOWN. -/
theorem partial_read_unknown (ev : Evidence) (ownerStop : Bool)
    (hs : ownerStop = false) (hc : ev.complete = false) :
    classify ev ownerStop = Decision.unknown "incomplete-read" := by
  unfold classify
  simp [hs, hc]

/-- A complete read with an eligible task claims the highest eligible task. -/
theorem complete_eligible_claims_top (ev : Evidence) (ownerStop : Bool) (t : WorkItem)
    (hs : ownerStop = false) (hc : ev.complete = true) (hb : bestEligible ev = some t) :
    classify ev ownerStop =
      Decision.claim { task := t.id, actor := ev.scope.seat, revision := 0 } := by
  unfold classify
  simp [hs, hc, classifyComplete, hb]

/-- Exhausted is only recorded for a complete read with no eligible, no held and no wait key. -/
theorem exhausted_is_genuine (ev : Evidence) (ownerStop : Bool)
    (h : classify ev ownerStop = Decision.exhausted) :
    ev.complete = true ∧ bestEligible ev = none ∧ hasHeld ev = false ∧ bestWait ev = none := by
  unfold classify at h
  cases ownerStop <;> simp at h
  by_cases hc : ev.complete = true
  · simp [hc, classifyComplete, classifyNoEligible] at h
    cases hb : bestEligible ev with
    | some t => simp [hb] at h
    | none =>
        by_cases hh : hasHeld ev = true
        · simp [hb, hh] at h
        · have hhfalse : hasHeld ev = false := by cases hv : hasHeld ev <;> simp_all
          refine ⟨hc, rfl, hhfalse, ?_⟩
          cases hw : bestWait ev with
          | none => rfl
          | some p => simp [hb, hh, hw] at h
  · simp [hc] at h

/-- A listen decision always names its key and still implies no eligible work. -/
theorem listen_implies_no_eligible (ev : Evidence) (ownerStop : Bool) (k : WaitKey) (reason : String)
    (h : classify ev ownerStop = Decision.listen k reason) :
    bestEligible ev = none := by
  unfold classify at h
  cases ownerStop <;> simp at h
  by_cases hc : ev.complete = true
  · simp [hc, classifyComplete, classifyNoEligible] at h
    cases hb : bestEligible ev with
    | none => rfl
    | some t => simp [hb] at h
  · simp [hc] at h

/-- A successful claim cannot duplicate a task lease already present. -/
theorem claimLease_no_duplicate (st : ScoreState) (l : Lease) (st' : ScoreState)
    (h : claimLease st l = some st') :
    leaseFor l st.leases = false := by
  unfold claimLease at h
  cases hb : leaseFor l st.leases <;> simp [hb] at h ⊢

/-- A partial scan leaves cursor, leases and pending ready events untouched. -/
theorem partial_scan_keeps_events (order : ObservationOrder) (st : ScoreState) (next : Cursor) (events : List PendingEvent) :
    (applyScan order st false next events).cursor = st.cursor ∧
    (applyScan order st false next events).events = st.events := by
  simp [applyScan]

/-- A complete scan never drops a ready event strictly after the returned cursor. -/
theorem complete_scan_keeps_future_ready (order : ObservationOrder) (st : ScoreState) (next : Cursor)
    (events : List PendingEvent) (e : PendingEvent)
    (horder : observedAtOrBefore order st.cursor next = true)
    (hready : e.ready = true) (hfuture : observedBefore order next e.cursor = true) (hin : e ∈ events) :
    e ∈ (applyScan order st true next events).events := by
  unfold applyScan
  have hcond : (true && observedAtOrBefore order st.cursor next) = true := by
    simp [horder]
  rw [ite_eq_left hcond]
  simp [hready, hfuture, hin]

/-- A complete scan never drops a prior pending ready event. -/
theorem complete_scan_keeps_prior_ready (order : ObservationOrder) (st : ScoreState) (next : Cursor)
    (events : List PendingEvent) (e : PendingEvent)
    (horder : observedAtOrBefore order st.cursor next = true)
    (hready : e.ready = true) (hin : e ∈ st.events) :
    e ∈ (applyScan order st true next events).events := by
  unfold applyScan
  have hcond : (true && observedAtOrBefore order st.cursor next) = true := by
    simp [horder]
  rw [ite_eq_left hcond]
  simp [hready, hin]

/-- A complete scan keeps a ready event observed after the prior cursor, even between prior and next. -/
theorem complete_scan_keeps_between_ready (order : ObservationOrder) (st : ScoreState) (next : Cursor)
    (events : List PendingEvent) (e : PendingEvent)
    (horder : observedAtOrBefore order st.cursor next = true)
    (hbetween : observedBefore order st.cursor e.cursor = true)
    (hready : e.ready = true) (hin : e ∈ events) :
    e ∈ (applyScan order st true next events).events := by
  unfold applyScan
  have hcond : (true && observedAtOrBefore order st.cursor next) = true := by
    simp [horder]
  rw [ite_eq_left hcond]
  simp [hready, hbetween, hin]
