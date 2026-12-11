### Changed

- Release qualification checks the tools actually running on the Studio and Contabo workers against one pinned test role. A worker with mismatched tools is refused before tests start, without falling back to the Studio.
