### Fixed

- Verify replays a planted box against the bead's own landed parent at any later export (ompkit-nqc79): `verifyBead` pins `PLANT_PARENT` to the first parent of the commit carrying the bead's `Bead:` trailer whenever the export is that commit or a descendant of it, instead of defaulting to the export's `HEAD~1`. A later main no longer replays the post-change tree vacuously, so the planted box fails as boxed and the bead stays closable.
