import OvnfsLifecycle

open OvnfsLifecycle

def phaseName : Phase → String
  | .absent => "absent"
  | .created => "created"
  | .stamped => "stamped"
  | .capped => "capped"
  | .live => "live"
  | .preserved => "preserved"
  | .removing => "removing"
  | .removed => "removed"

def decisionName : Decision → String
  | .committed => "committed"
  | .refused => "refused"

def kindName : EventKind → String
  | .create => "create"
  | .stamp => "stamp"
  | .capAdmit => "capAdmit"
  | .activate => "activate"
  | .handoff => "handoff"
  | .preserve => "preserve"
  | .beginRemove => "beginRemove"
  | .remove => "remove"
  | .reconcile => "reconcile"
  | .reap => "reap"
  | .census => "census"

def boolJson (b : Bool) : String := if b then "true" else "false"

def stateJson (s : State) : String :=
  s!"\{\"phase\":\"{phaseName s.phase}\",\"owner\":{s.owner},\"leaseTick\":{s.leaseTick},\"instanceId\":{s.instanceId},\"observedInstance\":{s.observedInstance},\"touched\":{s.touched},\"stamped\":{boolJson s.stamped},\"capped\":{boolJson s.capped},\"safeToRemove\":{boolJson s.safeToRemove},\"preserved\":{boolJson s.preserved},\"artifactVerified\":{boolJson s.artifactVerified},\"durable\":{boolJson s.durable},\"emptyReceipt\":{boolJson s.emptyReceipt},\"reachable\":{boolJson s.reachable},\"removalCount\":{s.removalCount}}"

def eventJson (e : Event) : String :=
  s!"\{\"kind\":\"{kindName e.kind}\",\"owner\":{e.owner},\"leaseTick\":{e.leaseTick},\"instanceId\":{e.instanceId},\"observedInstance\":{e.observedInstance},\"touched\":{e.touched},\"activeCount\":{e.activeCount},\"cap\":{e.cap},\"ownerLive\":{boolJson e.ownerLive},\"ownerKnown\":{boolJson e.ownerKnown},\"hasUniqueWork\":{boolJson e.hasUniqueWork},\"artifactVerified\":{boolJson e.artifactVerified},\"durable\":{boolJson e.durable},\"reachable\":{boolJson e.reachable},\"casOk\":{boolJson e.casOk},\"preserveOk\":{boolJson e.preserveOk},\"emptyReceipt\":{boolJson e.emptyReceipt}}"

def nextRandom (r : Nat) : Nat := (r * 1103515245 + 12345) % 2147483648

def pickKind (r : Nat) : EventKind :=
  match r % 11 with
  | 0 => .create
  | 1 => .stamp
  | 2 => .capAdmit
  | 3 => .activate
  | 4 => .handoff
  | 5 => .preserve
  | 6 => .beginRemove
  | 7 => .remove
  | 8 => .reconcile
  | 9 => .reap
  | _ => .census

def genEvent (trace j : Nat) (r : Nat) : Event × Nat :=
  let r1 := nextRandom r
  let kind :=
    if j = 0 then .create
    else if j = 1 then (if r1 % 3 = 0 then .census else .stamp)
    else if j = 2 then .capAdmit
    else if j = 3 then .activate
    else if j = 4 then (if r1 % 2 = 0 then .preserve else .handoff)
    else pickKind r1
  let r2 := nextRandom r1
  let baseInst := 1 + (trace % 3)
  let observed := if r2 % 7 = 0 then baseInst + 1 else baseInst
  let ev : Event := {
    kind := kind
    owner := 1 + (r2 % 2)
    leaseTick := r2 % 100
    instanceId := baseInst
    observedInstance := observed
    touched := r2 % 10
    activeCount := r2 % 6
    cap := 4
    ownerLive := r2 % 5 = 0
    ownerKnown := !(r2 % 13 = 0)
    hasUniqueWork := trace % 2 = 0
    artifactVerified := true
    durable := !(r2 % 17 = 0)
    reachable := true
    casOk := !(r2 % 19 = 0)
    preserveOk := !(r2 % 11 = 0)
    emptyReceipt := trace % 2 = 1
  }
  (ev, nextRandom r2)

def genTrace (trace seed : Nat) : List Event × Nat :=
  let r0 := nextRandom (seed + trace * 7919)
  let len := 1 + (r0 % 12)
  let rec loop (j : Nat) (r : Nat) (acc : List Event) : List Event × Nat :=
    if j >= len then (acc.reverse, r)
    else
      let (ev, r') := genEvent trace j r
      loop (j + 1) r' (ev :: acc)
  loop 0 (nextRandom r0) []

def runTrace (events : List Event) : List (String × State) × State :=
  let rec loop (s : State) (es : List Event) (decacc : List (String × State)) : List (String × State) × State :=
    match es with
    | [] => (decacc.reverse, s)
    | e :: rest =>
        let step := apply s e
        loop step.1 rest ((decisionName step.2, step.1) :: decacc)
  loop initial events []

def stepsJson (decisions : List (String × State)) : String :=
  let rec go (i : Nat) (xs : List (String × State)) : List String :=
    match xs with
    | [] => []
    | (d, s) :: rest => s!"\{\"index\":{i},\"decision\":\"{d}\",\"state\":{stateJson s}}" :: go (i + 1) rest
  "[" ++ String.intercalate "," (go 0 decisions) ++ "]"

def eventsJson (es : List Event) : String :=
  "[" ++ String.intercalate "," (es.map eventJson) ++ "]"

def traceLine (trace seed : Nat) : String :=
  let (events, _) := genTrace trace seed
  let (decisions, finalState) := runTrace events
  s!"\{\"trace\":{trace},\"seed\":{seed},\"events\":{eventsJson events},\"steps\":{stepsJson decisions},\"final\":{stateJson finalState}}"

def parseArgs (args : List String) (seed count : Nat) (out : Option String) : Nat × Nat × Option String :=
  match args with
  | [] => (seed, count, out)
  | "--seed" :: v :: rest =>
      match v.toNat? with
      | some n => parseArgs rest n count out
      | none => parseArgs rest seed count out
  | "--count" :: v :: rest =>
      match v.toNat? with
      | some n => parseArgs rest seed n out
      | none => parseArgs rest seed count out
  | "--out" :: v :: rest => parseArgs rest seed count (some v)
  | _ :: rest => parseArgs rest seed count out

def main (args : List String) : IO Unit := do
  let (seed, count, out) := parseArgs args 20261221 10000 none
  let lines := (List.range count).map (fun i => traceLine i seed)
  let text := String.intercalate "\n" lines ++ "\n"
  match out with
  | some path => IO.FS.writeFile path text
  | none => IO.print text
