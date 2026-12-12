### Fixed

- Kit updates no longer roll back just because a running seat retires scratch during the install smoke test. The macOS smoke-test sandbox denies writes to live Kit state; paths it cannot prove protected still fail verification.
