### Changed

- Deleted the `GOAL_SEND_REFUSED` guard: a fleet seat may type a `/goal` line into a pane again, while the self-close guard stays.
- Added `omp-kit goal-swap SESSION PANE OBJECTIVE`, which drops a seat's goal, answers the drop confirmation in the bound pane, types `/goal set`, and proves the fresh goal id and exact objective from the pane's journal; a missing confirmation, stale goal id or different objective is refused.
- Hardened the swap: an unproven drop, an enforcing-liveset refusal, or a composer draft now stops before the set, and drop, capture and confirmation keys go to the seat's bound window.
