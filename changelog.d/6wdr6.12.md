### Fixed

- Inbox wakes now hold while a seat's self-restart is in flight instead of starting a new turn over it. Queued Board messages wait durably and send exactly once after the restart or refusal, so the pane can reach the idle prompt the restart watcher needs.
