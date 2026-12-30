import OmpKit

open Lean OmpKit

def main : IO Unit :=
  IO.FS.writeFile "wave1-cases.json" ((toJson waveCases).compress ++ "\n")
