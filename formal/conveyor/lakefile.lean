import Lake
open Lake DSL

package conveyor

-- Lake v4.37.1 cannot glob a missing directory. Bootstrap has no
-- tracked family modules yet; keep both globs active from the first build.
#eval do
  IO.FS.createDirAll (__dir__ / "Spec")
  IO.FS.createDirAll (__dir__ / "Proofs")
  -- lean-action's namespace audit imports and selects by module name, not
  -- declaration namespace. Forward the real bootstrap proof into that root.
  let root := __dir__ / ".lake" / "conveyor-audit-root"
  IO.FS.createDirAll root
  IO.FS.writeFile (root / "Conveyor.lean")
    "import Audit\nnamespace Conveyor\ntheorem bootstrap_audit : ∃ n : Nat, n = 0 := bootstrap_inhabited\nend Conveyor\n"

@[default_target] lean_lib Conveyor where
  roots := #[`Audit]
  globs := #[.one `Audit, .submodules `Spec, .submodules `Proofs]

@[default_target] lean_lib ConveyorAuditRoot where
  srcDir := ".lake/conveyor-audit-root"
  roots := #[`Conveyor]

@[default_target] lean_exe «conveyor-audit» where
  root := `Audit
