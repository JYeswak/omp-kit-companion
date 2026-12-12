### Fixed
- Ending an OMP session no longer asks it to dispose of another task’s legacy scratch because a process ID was reused. Scratch attributed to the ending session still blocks until it is released.
