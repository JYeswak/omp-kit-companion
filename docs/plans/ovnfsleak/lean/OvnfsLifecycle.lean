/- OVNFS lifecycle custody model (OVNFS-LEAN1).
   States: Absent -> Created -> Stamped -> Capped -> Live -> Preserved -> Removing -> Removed.
   External reachability, owner observation, durability and CAS are inputs. -/
namespace OvnfsLifecycle

inductive Phase where
  | absent | created | stamped | capped | live | preserved | removing | removed
  deriving Repr, DecidableEq

inductive Decision where
  | committed | refused
  deriving Repr, DecidableEq

inductive EventKind where
  | create | stamp | capAdmit | activate | handoff | preserve | beginRemove
  | remove | reconcile | reap | census
  deriving Repr, DecidableEq

structure Event where
  kind : EventKind
  owner : Nat := 0
  leaseTick : Nat := 0
  instanceId : Nat := 0
  observedInstance : Nat := 0
  touched : Nat := 0
  activeCount : Nat := 0
  cap : Nat := 4
  ownerLive : Bool := false
  ownerKnown : Bool := true
  hasUniqueWork : Bool := false
  artifactVerified : Bool := false
  durable : Bool := false
  reachable : Bool := true
  casOk : Bool := true
  preserveOk : Bool := true
  emptyReceipt : Bool := true
  deriving Repr, DecidableEq

structure State where
  phase : Phase := .absent
  owner : Nat := 0
  leaseTick : Nat := 0
  instanceId : Nat := 0
  observedInstance : Nat := 0
  touched : Nat := 0
  stamped : Bool := false
  capped : Bool := false
  safeToRemove : Bool := false
  preserved : Bool := false
  artifactVerified : Bool := false
  durable : Bool := false
  emptyReceipt : Bool := false
  reachable : Bool := true
  removalCount : Nat := 0
  deriving Repr, DecidableEq

def initial : State := {}

def apply (s : State) (e : Event) : State × Decision :=
  match e.kind with
  | .create =>
      if s.phase = .absent && e.casOk then
        ({ s with
            phase := .created
            owner := e.owner
            leaseTick := e.leaseTick
            instanceId := e.instanceId
            observedInstance := e.instanceId
            touched := e.touched
            stamped := false
            capped := false
            safeToRemove := false
            preserved := false
            artifactVerified := false
            durable := false
            emptyReceipt := false
            reachable := true
            removalCount := 0 }, .committed)
      else (s, .refused)
  | .stamp =>
      if s.phase = .created && e.casOk && e.instanceId = s.instanceId then
        ({ s with
            phase := .stamped
            stamped := true
            owner := e.owner
            leaseTick := e.leaseTick
            touched := e.touched
            observedInstance := s.instanceId }, .committed)
      else (s, .refused)
  | .capAdmit =>
      if s.phase = .stamped && s.stamped && e.activeCount < e.cap && e.casOk then
        ({ s with
            phase := .capped
            capped := true
            touched := e.touched
            observedInstance := s.instanceId }, .committed)
      else (s, .refused)
  | .activate =>
      if s.phase = .capped && s.stamped && s.capped && e.casOk then
        ({ s with
            phase := .live
            owner := e.owner
            leaseTick := e.leaseTick
            touched := e.touched
            observedInstance := e.observedInstance }, .committed)
      else (s, .refused)
  | .handoff =>
      if (s.phase = .live || s.phase = .preserved) && e.casOk && e.ownerKnown then
        ({ s with
            owner := e.owner
            leaseTick := e.leaseTick
            observedInstance := e.observedInstance }, .committed)
      else (s, .refused)
  | .preserve =>
      if s.phase = .live && e.casOk && e.preserveOk && e.durable &&
          ((e.hasUniqueWork && e.artifactVerified && e.reachable) ||
            (!e.hasUniqueWork && e.emptyReceipt)) then
        ({ s with
            phase := .preserved
            preserved := true
            safeToRemove := true
            artifactVerified := e.artifactVerified
            durable := e.durable
            emptyReceipt := !e.hasUniqueWork
            reachable := e.reachable
            touched := e.touched
            observedInstance := s.instanceId }, .committed)
      else (s, .refused)
  | .beginRemove =>
      if s.phase = .preserved && s.safeToRemove && e.casOk && e.observedInstance = s.instanceId then
        ({ s with phase := .removing }, .committed)
      else (s, .refused)
  | .remove =>
      if (s.phase = .preserved || s.phase = .removing) && s.safeToRemove &&
          e.casOk && e.observedInstance = s.instanceId && s.removalCount = 0 then
        ({ s with phase := .removed, removalCount := 1 }, .committed)
      else (s, .refused)
  | .reconcile =>
      if s.phase = .removing then ({ s with phase := .preserved }, .committed)
      else (s, .committed)
  | .reap =>
      if s.phase = .preserved && s.safeToRemove && s.removalCount = 0 &&
          !e.ownerLive && e.ownerKnown && e.observedInstance = s.instanceId &&
          e.casOk && e.touched >= s.touched then
        ({ s with phase := .removed, removalCount := 1 }, .committed)
      else (s, .refused)
  | .census => (s, .committed)

def Invariant (s : State) : Prop :=
  (s.phase = .live → s.stamped = true ∧ s.capped = true ∧ s.removalCount = 0) ∧
  (s.phase = .stamped → s.stamped = true ∧ s.removalCount = 0) ∧
  (s.phase = .capped → s.stamped = true ∧ s.capped = true ∧ s.removalCount = 0) ∧
  (s.phase = .preserved → s.safeToRemove = true ∧ s.removalCount = 0) ∧
  (s.phase = .removing → s.safeToRemove = true ∧ s.removalCount = 0) ∧
  (s.phase = .removed → s.safeToRemove = true ∧ s.removalCount = 1) ∧
  (s.phase = .absent → s.removalCount = 0) ∧
  (s.phase = .created → s.removalCount = 0) ∧
  (s.removalCount ≤ 1)

inductive Reachable : State → Prop where
  | init : Reachable initial
  | step {s e} : Reachable s → (apply s e).2 = .committed → Reachable (apply s e).1

theorem invariant_initial : Invariant initial := by
  simp [Invariant, initial]

theorem step_preserves_invariant (s : State) (e : Event) (h : Invariant s)
    (hc : (apply s e).2 = .committed) : Invariant (apply s e).1 := by
  cases hk : e.kind
  · by_cases c : s.phase = .absent && e.casOk
    · simp [apply, hk, c, Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : s.phase = .created && e.casOk && e.instanceId = s.instanceId
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : s.phase = .stamped && s.stamped && e.activeCount < e.cap && e.casOk
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : s.phase = .capped && s.stamped && s.capped && e.casOk
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : (s.phase = .live || s.phase = .preserved) && e.casOk && e.ownerKnown
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : s.phase = .live && e.casOk && e.preserveOk && e.durable &&
        ((e.hasUniqueWork && e.artifactVerified && e.reachable) ||
          (!e.hasUniqueWork && e.emptyReceipt))
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : s.phase = .preserved && s.safeToRemove && e.casOk && e.observedInstance = s.instanceId
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : (s.phase = .preserved || s.phase = .removing) && s.safeToRemove &&
        e.casOk && e.observedInstance = s.instanceId && s.removalCount = 0
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · by_cases c : s.phase = .removing
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc ⊢; exact h
  · by_cases c : s.phase = .preserved && s.safeToRemove && s.removalCount = 0 &&
        !e.ownerLive && e.ownerKnown && e.observedInstance = s.instanceId &&
        e.casOk && e.touched >= s.touched
    · have hc' := hc; simp [apply, hk, c] at hc' ⊢; simp_all [Invariant]
    · simp [apply, hk, c] at hc
  · simpa [apply, hk] using h

theorem reachable_invariant {s : State} (h : Reachable s) : Invariant s := by
  induction h with
  | init => exact invariant_initial
  | step hr hc ih => exact step_preserves_invariant _ _ ih hc

theorem live_requires_stamp_and_cap {s : State} (h : Reachable s) :
    s.phase = .live → s.stamped = true ∧ s.capped = true := by
  intro hp
  have hi := (reachable_invariant h).1 hp
  exact ⟨hi.1, hi.2.1⟩

theorem remove_requires_durable_preservation {s : State} (h : Reachable s) :
    s.phase = .removed → s.safeToRemove = true := by
  intro hp
  exact ((reachable_invariant h).2.2.2.2.2.1 hp).1

theorem no_double_reap {s : State} (h : Reachable s) :
    s.phase = .removed → s.removalCount = 1 := by
  intro hp
  exact ((reachable_invariant h).2.2.2.2.2.1 hp).2

theorem active_or_unknown_not_removed (s : State) (e : Event)
    (hk : e.kind = .reap) (hactive : e.ownerLive = true) :
    (apply s e).2 = .refused ∧ (apply s e).1 = s := by
  simp [apply, hk, hactive]

theorem active_or_unknown_not_removed_unknown (s : State) (e : Event)
    (hk : e.kind = .reap) (hunknown : e.ownerKnown = false) :
    (apply s e).2 = .refused ∧ (apply s e).1 = s := by
  simp [apply, hk, hunknown]

theorem stale_instance_not_removed (s : State) (e : Event)
    (hk : e.kind = .reap) (hstale : e.observedInstance ≠ s.instanceId) :
    (apply s e).2 = .refused ∧ (apply s e).1 = s := by
  simp [apply, hk, hstale]

theorem handoff_preserves_custody (s : State) (e : Event)
    (hk : e.kind = .handoff) (hc : (apply s e).2 = .committed) :
    (apply s e).1.phase = s.phase ∧
    (apply s e).1.removalCount = s.removalCount ∧
    (apply s e).1.safeToRemove = s.safeToRemove ∧
    (apply s e).1.reachable = s.reachable := by
  by_cases hcond : (s.phase = .live || s.phase = .preserved) && e.casOk && e.ownerKnown
  · simp [apply, hk, hcond]
  · simp [apply, hk, hcond] at hc

theorem failed_preservation_keeps_checkout (s : State) (e : Event)
    (hk : e.kind = .preserve) (hfail : e.preserveOk = false) :
    (apply s e).2 = .refused ∧ (apply s e).1 = s := by
  simp [apply, hk, hfail]

theorem failed_preservation_keeps_checkout_weak (s : State) (e : Event)
    (hk : e.kind = .preserve) (hdurable : e.durable = false) :
    (apply s e).2 = .refused ∧ (apply s e).1 = s := by
  simp [apply, hk, hdurable]

theorem supersede_preserves_reachability (s : State) (e : Event)
    (hk : e.kind = .handoff) (hc : (apply s e).2 = .committed) :
    (apply s e).1.reachable = s.reachable ∧
    (apply s e).1.safeToRemove = s.safeToRemove := by
  have h := handoff_preserves_custody s e hk hc
  exact ⟨h.2.2.2, h.2.2.1⟩

end OvnfsLifecycle
