#!/usr/bin/env python3
"""Tests for scripts/check-bead-replayable.py (REPLAYGATE1, ompkit-14ice).

Covers the built-in control corpus (per-reason counts), the bead check against a
stub tracker, the planted refusal fixture naming the first offending line, the
export-sha close-reason requirement, and the historical audit baseline.
"""
from __future__ import annotations

import importlib.util
import json
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check-bead-replayable.py"


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


checker = _load("check_bead_replayable", SCRIPT)
kitlib_tmp = _load("kitlib_tmp", ROOT / "scripts" / "kitlib_tmp.py")
kitlib_run = _load("kitlib_run", ROOT / "scripts" / "kitlib_run.py")

GOOD_ACCEPTANCE = (
    "- [ ] [a] [build] control: the checker prints clean `printf clean` -> rc 0\n"
    "- [ ] [b] [build] planted: a prose box is refused `printf '1 fail\\n'` -> rc 1"
)
EXPORT_SHA = "0123456789abcdef0123456789abcdef01234567"
GOOD_REASON = f"verified by Reviewer (family: Test) on export {EXPORT_SHA}"


class ReplayGateTest(unittest.TestCase):
    def setUp(self) -> None:
        scratch_root = ROOT / "var" / "agent-tmp"
        scratch_root.mkdir(parents=True, exist_ok=True)
        self._owned = kitlib_tmp.owned_tmp(
            "replaygate-test", root=str(scratch_root), bead="ompkit-14ice"
        )
        self.tmp = Path(self._owned.path)
        self.addCleanup(self._owned.cleanup)
        self.bin = self.tmp / "bin"
        self.bin.mkdir()
        self.stub_show = self.tmp / "show.json"
        self.stub_list = self.tmp / "list.json"
        self.stub_show.write_text("[]\n", encoding="utf-8")
        self.stub_list.write_text('{"issues": []}\n', encoding="utf-8")
        stub = self.bin / "br"
        stub.write_text(
            "#!/bin/sh\n"
            "case \"$1\" in\n"
            "  list) cat \"$BR_STUB_LIST\" ;;\n"
            "  *) cat \"$BR_STUB_SHOW\" ;;\n"
            "esac\n",
            encoding="utf-8",
        )
        os.chmod(stub, 0o755)

    def _env(self) -> dict:
        env = dict(os.environ)
        env["PATH"] = f"{self.bin}{os.pathsep}{env.get('PATH', '')}"
        env["BR_STUB_SHOW"] = str(self.stub_show)
        env["BR_STUB_LIST"] = str(self.stub_list)
        return env

    def _cli(self, *args: str, cwd: Path | None = None, env: dict | None = None):
        result = kitlib_run.run(
            [sys.executable, str(SCRIPT), *args],
            deadline_s=30,
            cwd=str(cwd or ROOT),
            env=env if env is not None else self._env(),
            max_output_bytes=8 * 1024 * 1024,
        )
        out = (result.stdout + result.stderr).decode("utf-8", "replace")
        return result.rc, out, result

    def _write_show(self, bead: dict) -> None:
        self.stub_show.write_text(json.dumps([bead]), encoding="utf-8")

    # ---------------------------------------------------------------- controls

    def test_control_json_flags_every_bad_shape_with_per_reason_counts(self) -> None:
        rc, out, _ = self._cli("--json")
        self.assertEqual(rc, 0, out)
        doc = json.loads(out)
        self.assertEqual(doc["schema"], "replaygate/v1")
        self.assertEqual(doc["fail"], 0)
        self.assertEqual(doc["counts"]["no-command"], 2)
        self.assertEqual(doc["counts"]["no-expected-outcome"], 2)
        self.assertEqual(doc["counts"]["no-planted-negative"], 1)
        self.assertEqual(doc["counts"]["no-export-sha"], 1)
        self.assertIn("0 fail", doc["summary"])

    def test_control_text_prints_reason_counts_and_zero_fail(self) -> None:
        rc, out, _ = self._cli()
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)
        for reason in ("no-command", "no-expected-outcome", "no-planted-negative", "no-export-sha"):
            self.assertIn(reason, out)

    # ---------------------------------------------------------------- bead mode

    def test_replayable_bead_with_planted_and_sha_passes(self) -> None:
        self._write_show({
            "id": "ompkit-0ckbe.23", "status": "closed",
            "acceptance_criteria": (
                "- [x] [a] [build] control: the doc check prints clean "
                "`sh scripts/doc-status-check.sh .` -> rc 0 and prints \"clean\"\n"
                "- [x] [b] [build] planted: the parent doc lacks front matter "
                "`sh -c \"grep -q '^---$' docs/x.md\"` -> rc 1"
            ),
            "close_reason": "verified by VerifyCiFail on export 2fbe4d3c17: [a] clean; [b] rc 1",
        })
        rc, out, _ = self._cli("--bead", "ompkit-0ckbe.23")
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)

    def test_prose_box_is_refused_naming_first_offending_line(self) -> None:
        line = "- [ ] [a] [build] a prose sentence with no replay command"
        self._write_show({
            "id": "prose-1", "status": "closed",
            "acceptance_criteria": line + "\n- [ ] [b] [build] another sentence",
            "close_reason": GOOD_REASON,
        })
        rc, out, _ = self._cli("--bead", "prose-1")
        self.assertEqual(rc, 1, out)
        self.assertIn("acceptance line 1", out)
        self.assertIn(json.dumps(line), out)
        self.assertIn("no-command", out)

    def test_backtick_without_expected_outcome_is_refused(self) -> None:
        self._write_show({
            "id": "no-outcome-1", "status": "closed",
            "acceptance_criteria": (
                "- [ ] [a] [build] control: `printf ok` describes this in prose\n"
                "- [ ] [b] [build] planted: `printf '1 fail\\n'` -> rc 1"
            ),
            "close_reason": GOOD_REASON,
        })
        rc, out, _ = self._cli("--bead", "no-outcome-1")
        self.assertEqual(rc, 1, out)
        self.assertIn("no-expected-outcome", out)

    def test_missing_planted_negative_is_refused(self) -> None:
        self._write_show({
            "id": "no-plant-1", "status": "closed",
            "acceptance_criteria": "- [ ] [a] [build] control: prints ok `printf ok` -> rc 0",
            "close_reason": GOOD_REASON,
        })
        rc, out, _ = self._cli("--bead", "no-plant-1")
        self.assertEqual(rc, 1, out)
        self.assertIn("no-planted-negative", out)

    def test_close_reason_must_cite_export_sha(self) -> None:
        self._write_show({
            "id": "no-sha-1", "status": "in_review",
            "acceptance_criteria": GOOD_ACCEPTANCE,
            "close_reason": "",
        })
        rc, out, _ = self._cli("--bead", "no-sha-1", "--close-reason", "all green after a human read")
        self.assertEqual(rc, 1, out)
        self.assertIn("no-export-sha", out)
        rc, out, _ = self._cli("--bead", "no-sha-1", "--close-reason", GOOD_REASON)
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)

    def test_close_reason_refusal_reports_all_reasons_at_once(self) -> None:
        findings = checker.check_bead({
            "id": "all-bad", "status": "in_review",
            "acceptance_criteria": "- [ ] [a] [build] prose only",
            "close_reason": "",
        }, close_reason_override="closed without a sha")
        reasons = {finding["reason"] for finding in findings}
        self.assertEqual(
            reasons,
            {"no-command", "no-planted-negative", "no-export-sha"},
        )

    def test_v_judgement_box_and_no_tag_item_are_skipped(self) -> None:
        findings = checker.check_bead({
            "id": "v-box-1", "status": "closed",
            "acceptance_criteria": (
                GOOD_ACCEPTANCE + "\n"
                "- [x] [v] [build] reviewer judged the fixture carries both cases\n"
                "- [ ] a checklist item with no tags at all"
            ),
            "close_reason": GOOD_REASON,
        })
        self.assertEqual(findings, [])

    def test_control_prose_mentioning_planted_is_not_a_planted_negative(self) -> None:
        findings = checker.check_bead({
            "id": "prose-planted-1", "status": "closed",
            "acceptance_criteria": (
                "- [x] [a] [build] control: the planted fixture loads `printf ok` -> rc 0\n"
                "- [x] [a] [build] control: prints ok `printf ok` -> rc 0\n"
            ),
            "close_reason": GOOD_REASON,
        })
        reasons = {finding["reason"] for finding in findings}
        self.assertEqual(reasons, {"no-planted-negative"})

    def test_real_planted_role_word_still_counts(self) -> None:
        findings = checker.check_bead({
            "id": "real-planted-1", "status": "closed",
            "acceptance_criteria": (
                "- [x] [a] [build] control: prints ok `printf ok` -> rc 0\n"
                "- [x] [b] [build] planted: omits the payload `printf '1 fail\\n'` -> rc 1"
            ),
            "close_reason": GOOD_REASON,
        })
        self.assertEqual(findings, [])

    def test_phrase_only_and_non_build_planted_are_not_planted_witnesses(self) -> None:
        for name, line in (
            ("phrase-1", "- [x] [a] [build] preserve the fixture payload; planted negative rejects a missing payload `sh tests/replay.sh` -> rc 0"),
            ("landed-1", "- [x] [a] [landed] planted: missing payload rejected `sh tests/replay.sh` -> rc 1"),
        ):
            findings = checker.check_bead({
                "id": name, "status": "closed",
                "acceptance_criteria": line,
                "close_reason": GOOD_REASON,
            })
            reasons = {finding["reason"] for finding in findings}
            self.assertEqual(reasons, {"no-planted-negative"}, name)

    def test_permit_export_must_match_cited_close_reason_sha(self) -> None:
        bead = {
            "id": "permit-1", "status": "closed",
            "acceptance_criteria": GOOD_ACCEPTANCE,
        }
        unrelated = "verified on export " + "b" * 40
        findings = checker.check_bead(bead, close_reason_override=unrelated,
                                      expected_export=EXPORT_SHA)
        self.assertEqual({finding["reason"] for finding in findings}, {"no-export-sha"})
        matching = "verified on export " + EXPORT_SHA[:12]
        self.assertEqual(
            checker.check_bead(bead, close_reason_override=matching, expected_export=EXPORT_SHA), [])
        self.assertEqual(
            checker.check_bead(bead, close_reason_override=unrelated, expected_export="installed"), [])

    def test_close_reason_accepts_uppercase_hex_export_sha(self) -> None:
        bead = {"id": "upper-sha-1", "status": "closed", "acceptance_criteria": GOOD_ACCEPTANCE}
        upper = EXPORT_SHA.upper()
        self.assertEqual(
            checker.check_bead(bead, close_reason_override=f"verified on export {upper}",
                               expected_export=EXPORT_SHA), [])
        self.assertEqual(
            checker.check_bead(bead, close_reason_override=f"verified on export {upper[:12]}",
                               expected_export=EXPORT_SHA), [])
        self.assertEqual(
            checker.check_bead(bead, close_reason_override=f"verified on export {upper}", require_sha=True), [])
        bad = checker.check_bead(bead, close_reason_override="verified on export " + "A" * 6,
                                 expected_export=EXPORT_SHA)
        self.assertEqual({f["reason"] for f in bad}, {"no-export-sha"})

    def test_dotted_json_path_predicates_match_verify(self) -> None:
        for outcome in ("data.overall OK", "data.overall = OK", "data.overall == OK", "data.overall: OK"):
            self.assertTrue(checker.outcome_is_predicate(outcome), outcome)
            findings = checker.check_bead({
                "id": "dotted-1", "status": "closed",
                "acceptance_criteria": (
                    "- [x] [a] [build] control: doctor reads ok `printf ok` -> " + outcome + "\n"
                    "- [x] [b] [build] planted: degraded refused `printf x` -> rc 1"
                ),
                "close_reason": GOOD_REASON,
            })
            self.assertEqual(findings, [], outcome)
        # A sentence that does not start with a dotted path is still prose.
        self.assertFalse(checker.outcome_is_predicate("the data.overall is OK"))

    def test_closed_ompkit_7pfj1_dotted_live_box_is_not_unreplayable(self) -> None:
        # Native positive fixture verify-readback-predicate.test.ts:14-23; the closed bead used
        # `-> data.overall OK` on its [c] [live] box and was counted unreplayable-box before Review14Ice3.
        findings = checker.check_bead({
            "id": "ompkit-7pfj1", "status": "closed",
            "acceptance_criteria": (
                "- [x] [a] [build] the doctor scope reports the blocked open; planted negative: a hung open reported OK "
                "`bun test tests/cli/doctor-access.test.ts` -> 0 fail\n"
                "- [x] [b] [build] the update gate holds on a hung probe; planted negative: a bypassed hang still moves the link "
                "`bun test tests/cli/kit-update-health-gate.test.ts` -> 5 pass 0 fail\n"
                "- [x] [c] [live] on the Studio after the person answered the prompt, the doctor scope 'access' is OK; "
                "planted negative: none (live state, a measured fact) `omp-kit doctor --scope access --json` -> data.overall OK"
            ),
            "close_reason": "verified by PeachLeopard on export 32b3ca086a2a0f52dca977439f5526cb7860972b",
        })
        reasons = {finding["reason"] for finding in findings}
        self.assertNotIn("no-expected-outcome", reasons)
        self.assertNotIn("no-command", reasons)
        self.assertEqual(reasons, {"no-planted-negative"})

    def test_installed_permit_allows_deferred_live_acceptance_only(self) -> None:
        live = "- [x] [a] [live] on the installed kit `sh scripts/t.sh` -> 16 pass"
        after = "- [ ] [b] [after] after rollout `sh scripts/t.sh` -> 16 pass"
        child = {"id": "live-child-1", "status": "closed", "acceptance_criteria": live}
        self.assertEqual(
            checker.check_bead(child, close_reason_override="live readback of parent",
                               expected_export="installed"), [])
        self.assertEqual(
            checker.check_bead({**child, "acceptance_criteria": live + "\n" + after},
                               close_reason_override="live readback of parent",
                               expected_export="installed"), [])
        # An ordinary export permit still requires the planted [build] negative.
        exported = checker.check_bead(child, close_reason_override=GOOD_REASON,
                                      expected_export=EXPORT_SHA)
        self.assertEqual({f["reason"] for f in exported}, {"no-planted-negative"})
        # Installed permit does not waive the witness for an acceptance carrying a [build] box.
        build_only = checker.check_bead({
            "id": "build-only-1", "status": "closed",
            "acceptance_criteria": "- [x] [a] [build] control: prints ok `printf ok` -> rc 0",
        }, close_reason_override="live readback of parent", expected_export="installed")
        self.assertEqual({f["reason"] for f in build_only}, {"no-planted-negative"})
        # A malformed deferred box is still refused at shape check before any close.
        malformed = checker.check_bead({
            "id": "malformed-live-1", "status": "open",
            "acceptance_criteria": "- [ ] [a] [live] prose-only live box with no replay command",
        }, close_reason_override="live readback of parent", expected_export="installed")
        self.assertEqual({f["reason"] for f in malformed}, {"no-command"})

    def test_installed_permit_admits_checked_build_with_live_readback(self) -> None:
        # AmberHeron: native verify admits a bead whose OPEN boxes are all live/after; a checked [build]
        # box was already verified. Verify ticks [b] before close, so both pre- and post-tick shapes close.
        open_live = (
            "- [x] [a] [build] control: earlier verified box `true` -> rc 0\n"
            "- [ ] [b] [live] readback `printf ok` -> rc 0 and contains ok"
        )
        ticked = open_live.replace("- [ ] [b]", "- [x] [b]")
        pre = {"id": "checked-build-live", "status": "open", "acceptance_criteria": open_live}
        post = {"id": "checked-build-live", "status": "closed", "acceptance_criteria": ticked}
        self.assertEqual(
            checker.check_bead(pre, close_reason_override="live readback of parent",
                               expected_export="installed"), [])
        self.assertEqual(
            checker.check_bead(post, close_reason_override="live readback of parent",
                               expected_export="installed"), [])
        # The same shape under an ordinary export permit still needs the planted [build] witness.
        exported = checker.check_bead(post, close_reason_override=GOOD_REASON,
                                      expected_export=EXPORT_SHA)
        self.assertEqual({f["reason"] for f in exported}, {"no-planted-negative"})
        # An unchecked [build] obligation is never dropped under the installed permit.
        open_build = (
            "- [ ] [a] [build] control: not yet verified `true` -> rc 0\n"
            "- [ ] [b] [live] readback `printf ok` -> rc 0"
        )
        refused = checker.check_bead(
            {"id": "open-build-live", "status": "open", "acceptance_criteria": open_build},
            close_reason_override="live readback of parent", expected_export="installed")
        self.assertEqual({f["reason"] for f in refused}, {"no-planted-negative"})

    def test_cli_installed_permit_accepts_deferred_live_only_bead(self) -> None:
        self._write_show({
            "id": "live-child-cli", "status": "open", "assignee": "Author", "labels": [],
            "acceptance_criteria": "- [ ] [a] [live] on the installed kit `sh scripts/t.sh` -> 16 pass",
        })
        rc, out, _ = self._cli("--bead", "live-child-cli", "--close-reason", "live readback of parent",
                               "--permit-export", "installed")
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)

    # ---------------------------------------------------------------- audit mode

    def test_audit_history_reports_baseline_and_live_counts(self) -> None:
        issues = [
            {"id": "a", "status": "closed", "acceptance_criteria": GOOD_ACCEPTANCE, "close_reason": GOOD_REASON},
            {"id": "b", "status": "closed", "acceptance_criteria": "", "close_reason": GOOD_REASON},
            {"id": "c", "status": "closed",
             "acceptance_criteria": "- [ ] [a] [build] prose box", "close_reason": GOOD_REASON},
            {"id": "d", "status": "closed",
             "acceptance_criteria": "- [ ] [a] [build] control: `printf ok` -> rc 0",
             "close_reason": GOOD_REASON},
            {"id": "e", "status": "closed", "acceptance_criteria": GOOD_ACCEPTANCE,
             "close_reason": "closed with no export sha"},
        ]
        self.stub_list.write_text(json.dumps({"issues": issues}), encoding="utf-8")
        rc, out, _ = self._cli("--audit-history", "--json")
        self.assertEqual(rc, 0, out)
        doc = json.loads(out)
        self.assertEqual(doc["baseline"]["non_replayable"], 1093)
        self.assertEqual(set(doc["baseline"]["reasons"]), {
            "no-boxes", "unreplayable-box", "no-planted-negative", "no-export-sha"})
        self.assertEqual(doc["current"]["closed"], 5)
        self.assertEqual(doc["current"]["replayable"], 1)
        self.assertEqual(doc["current"]["non_replayable"], 4)
        self.assertEqual(doc["current"]["reasons"], {
            "no-boxes": 1, "unreplayable-box": 1, "no-planted-negative": 1, "no-export-sha": 1})
        self.assertIn("0 fail", doc["summary"])

    def test_audit_history_text_prints_baseline_1093_and_four_reason_counts(self) -> None:
        self.stub_list.write_text('{"issues": []}\n', encoding="utf-8")
        rc, out, _ = self._cli("--audit-history")
        self.assertEqual(rc, 0, out)
        self.assertIn("1093", out)
        self.assertIn("no-boxes 247", out)
        self.assertIn("unreplayable-box 767", out)
        self.assertIn("no-planted-negative 70", out)
        self.assertIn("no-export-sha 9", out)
        self.assertIn("0 fail", out)

    # ---------------------------------------------------------------- fixture mode

    def test_shipped_replay_bad_fixture_is_refused_naming_first_line(self) -> None:
        rc, out, _ = self._cli("--root", "tests/fixtures/replay-bad", cwd=ROOT)
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)
        self.assertIn("REFUSED replay-bad: first offending line is acceptance line 1", out)
        self.assertIn("prose-only acceptance box with no replay command and no expected outcome", out)

    def test_fixture_pass_expectation_accepts_good_bead(self) -> None:
        root = self.tmp / "good"
        root.mkdir()
        (root / "fixture.txt").write_text(json.dumps({
            "id": "good-1", "status": "closed",
            "acceptance_criteria": GOOD_ACCEPTANCE, "close_reason": GOOD_REASON,
        }), encoding="utf-8")
        (root / "expect.json").write_text('{"expect": "pass"}\n', encoding="utf-8")
        rc, out, _ = self._cli("--root", str(root), cwd=ROOT)
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)
        self.assertIn("ACCEPTED good-1", out)

    def test_fixture_expectation_mismatch_fails(self) -> None:
        root = self.tmp / "mismatch"
        root.mkdir()
        (root / "fixture.txt").write_text(json.dumps({
            "id": "good-1", "status": "closed",
            "acceptance_criteria": GOOD_ACCEPTANCE, "close_reason": GOOD_REASON,
        }), encoding="utf-8")
        (root / "expect.json").write_text('{"expect": "refuse"}\n', encoding="utf-8")
        rc, out, _ = self._cli("--root", str(root), cwd=ROOT)
        self.assertEqual(rc, 1, out)
        self.assertIn("1 fail", out)

    def test_fixture_invalid_expect_value_fails_closed(self) -> None:
        root = self.tmp / "invalid-expect"
        root.mkdir()
        (root / "fixture.txt").write_text(json.dumps({
            "id": "good-1", "status": "closed",
            "acceptance_criteria": GOOD_ACCEPTANCE, "close_reason": GOOD_REASON,
        }), encoding="utf-8")
        (root / "expect.json").write_text('{"expect": "reject"}\n', encoding="utf-8")
        rc, out, _ = self._cli("--root", str(root), cwd=ROOT)
        self.assertEqual(rc, 1, out)
        self.assertIn("expect must be refuse or pass", out)
        self.assertNotIn("ACCEPTED good-1", out)

    def test_fixture_rejects_zero_or_invalid_bead_objects(self) -> None:
        cases = (
            ("empty-list", [], "has no bead objects"),
            ("null-member", [None], "member 1 is not a bead object"),
            ("missing-id", [{}], "member 1 has no string id"),
        )
        for name, payload, expected in cases:
            root = self.tmp / name
            root.mkdir()
            (root / "fixture.txt").write_text(json.dumps(payload), encoding="utf-8")
            (root / "expect.json").write_text('{"expect": "refuse"}\n', encoding="utf-8")
            rc, out, _ = self._cli("--root", str(root), cwd=ROOT)
            self.assertEqual(rc, 1, f"{name}: {out}")
            self.assertIn(expected, out)
            self.assertNotIn("refused as expected", out)

    def test_fixture_valid_refusal_control_still_passes(self) -> None:
        root = self.tmp / "valid-refuse"
        root.mkdir()
        (root / "fixture.txt").write_text(json.dumps([{
            "id": "prose-1", "status": "closed",
            "acceptance_criteria": "- [ ] [a] [build] prose-only box with no command",
            "close_reason": GOOD_REASON,
        }]), encoding="utf-8")
        (root / "expect.json").write_text('{"expect": "refuse"}\n', encoding="utf-8")
        rc, out, _ = self._cli("--root", str(root), cwd=ROOT)
        self.assertEqual(rc, 0, out)
        self.assertIn("0 fail", out)
        self.assertIn("REFUSED prose-1: first offending line is acceptance line 1", out)


if __name__ == "__main__":
    unittest.main()
