### Fixed

- The unattended updater records a verified installation after smoke, plugin relink, and service readback without waiting for every project's hooks. Hook failures remain visible and retry against the exact active release without rerunning repositories that already settled.
