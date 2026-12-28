- An agent now sees a short aside when an ee memory matches an incoming agent message, the file it is about to edit, an error it just hit, or a command that finally succeeded after failures, and can mark whether that memory helped.
- Each hook can be turned off independently with `EE_AMBIENT_HOOK_AGENT_MESSAGE=off`, `EE_AMBIENT_HOOK_FIRST_EDIT=off`, `EE_AMBIENT_HOOK_AFTER_ERROR=off` and `EE_AMBIENT_HOOK_WRITE_REMINDER=off`; all four with `EE_AMBIENT_CONTEXT=off`, and the shared recall interval is `EE_AMBIENT_HOOK_AGENT_INTERVAL_MS` (default 60 s, minimum 15 s).

- Shown ee memory ids are validated to a canonical safe id before any outcome reminder, and outcome reminders say they are tool notices rather than retrieved memories.

- README documents the ee ambient hook extension and its environment switches.

- The ee ambient session-start runner and its hook timeout test now validate the recorded leader pid with kitlib safePid before sending SIGKILL.
