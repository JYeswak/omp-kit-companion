### Fixed

- `disk-admit` now checks both a build volume’s quota and free space in its shared APFS
  container. A build that fits the quota is refused if it would take the container below
  its safety floor or if current container capacity cannot be established.
  Bead: ompkit-h3pto.45.
