import Lean
import OmpKit.OracleSupport
import OmpKit.Spec.Bootstrap

open Lean

def main (args : List String) : IO UInt32 :=
  OmpKit.OracleSupport.run "bootstrap" (fun b : Bool => OmpKit.bootstrapGate b)
    [("quiet", false), ("admit", true)] args
