import OmpKit.OracleSupport
import OmpKit.Spec.Bootstrap

open Lean OmpKit OmpKit.OracleSupport

def main : List String → IO UInt32 :=
  run "bootstrap" (fun b : Bool => b && true) [("quiet", false), ("admit", true)]
