### Fixed

`writewatch census` from an installed release raised `[Errno 2]` because `scripts/writewatch.py` resolves its
producer registry beside itself (`Path(__file__).resolve().parent / "writewatch-producers.json"`) and 0.2.202 shipped
the recorder without the registry. A release now ships both files together, the packaging check refuses a staged
release that separates them (`MISSING_PRODUCER_REGISTRY`), and a census that cannot find its registry refuses by name
(`REGISTRY_MISSING: <path>`) instead of printing a raw OS error.

Bead: ompkit-js5ps