### Fixed

- Release cuts now wait for the next heavy-work slot ahead of ordinary work and keep it until the cutter exits. Release priority has a bounded wait and its own load ceiling; it does not bypass disk or slot admission.
