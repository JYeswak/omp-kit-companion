### Fixed

- The local release cutter and Developer ID signer now verify that the signing keychain is locked before running a signed candidate or publishing. If locking or status readback fails, release stops and cleanup retries the relock.
