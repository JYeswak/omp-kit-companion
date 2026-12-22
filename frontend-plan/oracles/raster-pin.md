# Oracle: software raster capture pin (frozen 2026-12-21)

- Media rows that wait on this pin: webgpu (realethersim 128), three
  (matterviz 46), webgl (franken-sim 6, franken-chemistry 4,
  jeffrey-emanuel 2), raster (classic-patents 5, annus-mirabilis 4,
  frankensqlite 1, mcp-agent-mail 12, frankentui 3), png
  (jeffreysprompts 12), canvas-WebGL (agent-flywheel 1).
- The pin records one image reference with version digest plus the exact
  replay command and the capturing host.
- Fixture capture replays byte-identical across two runs on the pinned
  image; an unpinned tag or a dropped digest fails replay.
- Two-machine proof: Studio render versus Contabo render byte comparison
  on the pinned raster; host-dependent bytes fail parity (the publish
  gate binds the pinned environment, never a host name).
