---
condition:
  # Command-word anchor: wire start, the JSON command opener, a shell separator,
  # or sudo. Leading VAR= assignments are consumed at wire start and after the
  # JSON opener (FOO=1 pkill still kills). A bare space is not enough: prose
  # ('never pkill ...') must stay quiet.
  - 'pkill(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)pkill)(?![\w-])(?=[ \t]+[^\s|"\\])'
  - 'killall(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)killall)(?![\w-])(?=[ \t]+[^\s|"\\])'
  - 'kill(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)kill)(?![\w-])[ \t]+(?:-[A-Za-z0-9]+[ \t]+)*(?:\$\(|`)[ \t]*(?:pgrep|pidof|ps)(?![\w-])'
  - 'pgrep(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)pgrep)(?![\w-])(?:[^|;&"\\]|\\.)*(?:\|(?:[^|;&"\\]|\\.)*)*\|[ \t]*xargs[ \t]+(?:-[^\s|;&"\\]+[ \t]+)*kill(?![\w-])'
  - 'pidof(?<=(?:^\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|"command"\s*:\s*"\s*(?:[A-Za-z_][A-Za-z0-9_]*=[^\s"\\;&|]*\s+)*|[;&|()]\s*|\bsudo\s+|\\n(?:\\{1,3}t|\s)*|\\t)pidof)(?![\w-])(?:[^|;&"\\]|\\.)*(?:\|(?:[^|;&"\\]|\\.)*)*\|[ \t]*xargs[ \t]+(?:-[^\s|;&"\\]+[ \t]+)*kill(?![\w-])'
scope: tool:bash
interruptMode: tool-only
---
This call kills by name or pattern, which stops processes other agents started on this shared machine. It was blocked before it ran. `~/.agents/AGENTS.md` rule 6 allows stopping only processes you started yourself, by a PID you recorded: kill that exact PID (from your own lane or job log, or `$!`), or use `pt` to triage a stuck process. Never `pkill`, `killall`, `kill $(pgrep ...)` or `pgrep ... | xargs kill`. `pkill -P $$` is blocked too: take your children's PIDs from `jobs -p` instead. If you really need a name match, ask the operator.
