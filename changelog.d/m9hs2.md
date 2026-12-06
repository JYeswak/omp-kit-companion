### Added
- Release signing now accepts ML-DSA-65 (FIPS 204) as well as Ed25519. `package-release.sh --sign-key` takes either private key, and `verify-release.sh --pubkey` picks the scheme from the public key and requires that scheme's exact signature length (64 bytes for Ed25519, 3309 for ML-DSA-65), so a signature of the other scheme or any other key type is refused (ompkit-m9hs2).
