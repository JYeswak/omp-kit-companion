### Fixed
- A Board outage while the pipeline releases the builder's hold after a green build now defers the run to the next tick (`DEFERRED:board-unavailable`) instead of ending it `BLOCKED:reservation` and discarding the finished build. The next tick releases first, then reserves. A release refused for another reason (not the owner) stays terminal (ompkit-ugweb).
