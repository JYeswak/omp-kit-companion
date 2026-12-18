# TASKWAKE1: wake seats on task events and direct mentions

Wake seats on Board task events and direct mentions per Vercel's agent-swarm
guide, not on thread replies. The chief also wakes on any block/fail in the
chief and decisions channels, and once when any other block stays unresolved
15 minutes. A bare task assignment wakes its assignee; a task created with a
pending need stays quiet until it turns ready.
