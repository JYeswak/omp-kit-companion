"""Exercise hosted mode and its receipt at the existing release reuse boundary."""
from __future__ import annotations

import contextlib
import io
import json
import unittest
from pathlib import Path
from unittest.mock import patch

import release_reuse_test as fixture
from release_reuse_test import BASE_VERSION, SOURCE_SHA, final_authority, owned_tmp, release_reuse


def hosted_receipt_artifacts(values, existing):
    def read(repository, row, expected):
        if row["name"] == "hosted-notarization-receipt-attempt-1" and expected == {"notarization.json"}:
            return {"notarization.json": json.dumps(values["hosted_receipt"]).encode()}
        return existing(repository, row, expected)
    return read


class HostedSigningPolicyTest(unittest.TestCase):
    def test_exact_source_can_select_hosted_developer_id_without_local_signer(self) -> None:
        config = "scripts/release-signing.json"

        def command(argv):
            if argv == ["git", "ls-tree", SOURCE_SHA, "--", config]:
                return "config exists"
            self.assertEqual(argv, ["git", "show", f"{SOURCE_SHA}:{config}"])
            return json.dumps({"schema_version": 1, "darwin_signing": "hosted-developer-id"})

        with patch.object(release_reuse, "_command", side_effect=command):
            self.assertEqual(release_reuse.darwin_signing(SOURCE_SHA), "hosted-developer-id")
            self.assertFalse(release_reuse.devid_protocol(SOURCE_SHA))

    def test_hosted_developer_id_requires_notarization_from_exact_qualification_attempt(self) -> None:
        with owned_tmp("release-signing-policy-test") as directory:
            root = Path(directory)
            args, values = fixture.RollingReleaseTest().final_fixture(root)
            with final_authority(values), patch.object(release_reuse, "darwin_signing", return_value="hosted-developer-id"):
                with self.assertRaisesRegex(ValueError, "native artifact snapshot is missing or ambiguous"):
                    release_reuse.main(args)
                hosted = dict(values["artifacts"]["artifacts"][0], id=9999,
                              name="hosted-notarized-darwin-arm64-none-attempt-1")
                receipt_artifact = dict(hosted, id=9998, name="hosted-notarization-receipt-attempt-1")
                values["artifacts"]["artifacts"].extend((hosted, receipt_artifact))
                values["hosted_receipt"] = {"source_sha": SOURCE_SHA, "version": BASE_VERSION, "archive_sha256": "a" * 64}
                (root / "artifacts.json").write_text(json.dumps(values["artifacts"]))
                read = hosted_receipt_artifacts(values, release_reuse._artifact_files)
                with patch.object(release_reuse, "_artifact_files", side_effect=read):
                    with contextlib.redirect_stdout(io.StringIO()) as stdout:
                        self.assertEqual(release_reuse.main(args), 0)
                    self.assertIn(f"hosted_darwin_sha256={'a' * 64}", stdout.getvalue())
                    values["hosted_receipt"]["version"] = "9.9.9"
                    with self.assertRaisesRegex(ValueError, "receipt does not bind the exact source/version/digest"):
                        release_reuse.main(args)
                    values["hosted_receipt"]["version"] = BASE_VERSION
                    hosted["workflow_run"] = dict(hosted["workflow_run"], id=0)
                    (root / "artifacts.json").write_text(json.dumps(values["artifacts"]))
                    with self.assertRaisesRegex(ValueError, "foreign native attempt attribution"):
                        release_reuse.main(args)


if __name__ == "__main__":
    unittest.main()
