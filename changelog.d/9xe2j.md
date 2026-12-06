### Fixed
- The next-version advance now lands while the conveyor keeps landing: when hosted main moved during its commit gate and every commit since its parent is disjoint from the advance's paths, it re-parents the prepared commit onto the new tip without rerunning the commit gate, and still refuses `NEXT_VERSION_MAIN_MOVED` on any path overlap (ompkit-9xe2j).
