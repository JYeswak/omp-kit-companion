"""G3 rebuild determinism: build the same corpus twice into separate dirs and compare bytes.

Writes <out>/g3-rebuild.json. Exits 1 on any difference, so it can gate rather than narrate.
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CORPUS = os.path.expanduser("~/.local/state/omp-kit/skillpick/corpus.jsonl")
OUT = os.path.expanduser("~/.local/state/omp-kit/skillpick/proof")
HOMES = [h for h in os.environ.get("OMP_KIT_SKILL_HOMES", "").split(":") if h]


def sha(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def main() -> int:
    if not HOMES:
        print("set OMP_KIT_SKILL_HOMES to the homes the corpus was built from", file=sys.stderr)
        return 2
    sys.path.insert(0, os.path.dirname(HERE))
    from kitlib_tmp import owned_tmp  # the kit's one scratch allocator (tempsafe range)

    owned = owned_tmp("g3-rebuild")
    base = str(owned.path)
    try:
        shas = []
        for name in ("a", "b"):
            out = os.path.join(base, name)
            env = dict(os.environ)
            sys.path.insert(0, os.path.dirname(HERE))
            from kitlib_run import run as bounded_run

            r = bounded_run([sys.executable, os.path.join(HERE, "build_index.py"),
                             "--corpus", CORPUS, "--out", out],
                            deadline_s=900, env=env, max_output_bytes=1 << 20)
            if r.rc != 0:
                err = (r.stderr or b"").decode("utf-8", "replace")[-400:]
                print(f"build {name} failed rc={r.rc}: {err}", file=sys.stderr)
                return 1
            with open(os.path.join(out, "manifest.json"), encoding="utf-8") as fh:
                manifest = json.load(fh)
            shas.append({"db": sha(os.path.join(out, "skillpick.sqlite")),
                         "vocab": sha(os.path.join(out, "vocab.json")),
                         "manifest": manifest})
        a, b = shas
        # The stamp is a claim about the library as it is NOW, not just about the other build.
        sys.path.insert(0, HERE)
        from common import corpus_live_sha
        live = corpus_live_sha(tuple(HOMES))
        result = {
            "db_sha_equal": a["db"] == b["db"],
            "vocab_equal": a["vocab"] == b["vocab"],
            "index_sha_equal": a["manifest"].get("index_sha") == b["manifest"].get("index_sha"),
            "sections": a["manifest"].get("sections"),
            "stamp_equal_across_builds": a["manifest"].get("corpus_live_sha256")
            == b["manifest"].get("corpus_live_sha256"),
            "stamp_matches_live": a["manifest"].get("corpus_live_sha256") == live,
            "db_sha256": a["db"],
            "index_sha": a["manifest"].get("index_sha"),
        }
        os.makedirs(OUT, exist_ok=True)
        with open(os.path.join(OUT, "g3-rebuild.json"), "w", encoding="utf-8") as fh:
            json.dump(result, fh, indent=2, sort_keys=True)
        print(json.dumps(result, sort_keys=True))
        # A null key compares equal to a null key: require the sha to exist before trusting it.
        gates = [result[k] for k in ("db_sha_equal", "vocab_equal", "index_sha_equal",
                                     "stamp_equal_across_builds",
                                     "stamp_matches_live")] + [bool(result["index_sha"])]
        return 0 if all(gates) else 1
    finally:
        owned.cleanup()


if __name__ == "__main__":
    sys.exit(main())
