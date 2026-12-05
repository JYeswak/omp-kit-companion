### Fixed
- The `LSOFLOAD1` hard-link test no longer fails when APFS reports the other hard-link name of the same inode; it accepts exactly the inode's two names, and a wrong descriptor still fails (ompkit-ni1bm).
