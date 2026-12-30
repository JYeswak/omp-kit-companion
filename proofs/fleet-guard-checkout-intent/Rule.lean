/-! Fleet-guard OVNFS-GUARD1 creation intent and managed admission.

The rule distinguishes inert commands, a complete supported named creation, and
unsupported/unresolved creation. A managed creation is admitted only with all
current admission facts. The driver maps these labels to the real matcher and
consumer; parser coverage and executable resolution stay adapter tests. -/
namespace Rule

inductive Intent where
  | notNew
  | managedNew (name : String) (alternateStore : Bool)
  | unsupportedOrUnresolved (reason : String)
deriving Repr, DecidableEq

structure Facts where
  knownSeat : Bool
  knownSession : Bool
  knownToolCall : Bool
  oneCall : Bool
  managedStore : Bool
  literalName : Bool
  capAvailable : Bool
  ownerCapAvailable : Bool
  uniqueName : Bool
  notInFlight : Bool
deriving Repr, DecidableEq, Inhabited

def allFacts (f : Facts) : Bool :=
  f.knownSeat && f.knownSession && f.knownToolCall && f.oneCall && f.managedStore &&
    f.literalName && f.capAvailable && f.ownerCapAvailable && f.uniqueName && f.notInFlight

def admitManagedNew (intent : Intent) (f : Facts) : Bool :=
  match intent with
  | .managedNew _ _ => allFacts f
  | .notNew => false
  | .unsupportedOrUnresolved _ => false

theorem admitted_iff (intent : Intent) (f : Facts) :
    admitManagedNew intent f = true ↔
      (∃ name alternateStore, intent = .managedNew name alternateStore) ∧ allFacts f = true := by
  cases intent with
  | notNew => simp [admitManagedNew]
  | managedNew name alternateStore => simp [admitManagedNew]
  | unsupportedOrUnresolved reason => simp [admitManagedNew]

theorem notNew_not_admitted (f : Facts) : admitManagedNew .notNew f = false := rfl

theorem unsupported_not_admitted (reason : String) (f : Facts) :
    admitManagedNew (.unsupportedOrUnresolved reason) f = false := rfl

def goodFacts : Facts :=
  { knownSeat := true, knownSession := true, knownToolCall := true, oneCall := true,
    managedStore := true, literalName := true, capAvailable := true, ownerCapAvailable := true,
    uniqueName := true, notInFlight := true }

theorem accepted_branch :
    admitManagedNew (.managedNew "x" false) goodFacts = true := rfl

def modelClass : Intent → String
  | .notNew => "not-applicable"
  | .managedNew _ _ => "managed"
  | .unsupportedOrUnresolved _ => "refused"

theorem admitted_class (intent : Intent) (f : Facts) (h : admitManagedNew intent f = true) :
    modelClass intent = "managed" := by
  cases intent with
  | notNew => simp [admitManagedNew] at h
  | managedNew name alternateStore => rfl
  | unsupportedOrUnresolved reason => simp [admitManagedNew] at h

def parseCase : String → Option Intent
  | "inert-loop" => some .notNew
  | "inert-test" => some .notNew
  | "inert-board" => some .notNew
  | "help" => some .notNew
  | "managed" => some (.managedNew "x" false)
  | "managed-cd" => some (.managedNew "x" false)
  | "managed-env" => some (.managedNew "x" false)
  | "multi" => some (.unsupportedOrUnresolved "multiple creations")
  | "opaque" => some (.unsupportedOrUnresolved "opaque launcher")
  | "dynamic" => some (.unsupportedOrUnresolved "dynamic launcher")
  | "unrecognized" => some (.unsupportedOrUnresolved "unsupported flags")
  | _ => none

def show? (line : String) : Option String :=
  match parseCase line with
  | some intent => some (modelClass intent)
  | none => none

def cases : List String := [
  "inert-loop", "inert-test", "inert-board", "help",
  "managed", "managed-cd", "managed-env",
  "multi", "opaque", "dynamic", "unrecognized"
]

end Rule
