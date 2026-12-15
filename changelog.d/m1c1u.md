### Fixed

- Release preflight now waits in the heavy-work queue and takes the next available slot ahead of ordinary work. Release priority has a bounded wait and its own load ceiling; it does not bypass disk or slot admission.
