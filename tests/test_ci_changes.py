"""Regression checks for documentation-only CI skipping."""

import subprocess
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from ci_changes import documentation_only, should_run


class ChangeDetectionTests(unittest.TestCase):
    def test_only_known_documentation_is_skippable(self):
        self.assertTrue(documentation_only(["README.md", "documentation/project/demo-script.md"]))
        for paths in ([], ["frontend/src/App.tsx"], ["backend/README.md", "backend/app/main.py"],
                      [".github/workflows/frontend-test.yml"], ["tests/fixtures/input.md"], ["render.yaml"]):
            with self.subTest(paths=paths):
                self.assertFalse(documentation_only(paths))

    def test_pull_request_checks_the_entire_pr_not_just_the_latest_commit(self):
        event = {"pull_request": {"base": {"sha": "a" * 40}, "head": {"sha": "b" * 40}}}
        with patch("ci_changes.subprocess.check_output", return_value="README.md\0backend/app/main.py\0") as diff:
            self.assertTrue(should_run("pull_request", event))
            self.assertEqual(diff.call_args.args[0][-1], "a" * 40 + "..." + "b" * 40)
            self.assertIn("--no-renames", diff.call_args.args[0])

    def test_push_can_skip_a_documentation_only_commit(self):
        with patch("ci_changes.subprocess.check_output", return_value="documentation/project/demo-script.md\0") as diff:
            self.assertFalse(should_run("push", {"before": "a" * 40, "after": "b" * 40}))
            self.assertEqual(diff.call_args.args[0][-1], "a" * 40 + ".." + "b" * 40)

    def test_uncertain_diffs_and_non_diff_events_run_validation(self):
        for name, event in (("workflow_dispatch", {}), ("merge_group", {}),
                            ("push", {"before": "0" * 40, "after": "b" * 40}), ("push", {})):
            with self.subTest(name=name, event=event):
                self.assertTrue(should_run(name, event))
        with patch("ci_changes.subprocess.check_output", side_effect=subprocess.CalledProcessError(1, "git")):
            self.assertTrue(should_run("push", {"before": "a" * 40, "after": "b" * 40}))


class RealDiffTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix="odin-ci-diff-")
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.git("init", "-q")
        (self.root / "README.md").write_text("Initial docs\n", encoding="utf-8")
        (self.root / "app.py").write_text("print('initial')\n", encoding="utf-8")
        self.initial = self.commit()
        self.diff = patch("ci_changes.subprocess.check_output", side_effect=self.read_diff)
        self.diff.start()
        self.addCleanup(self.diff.stop)

    def git(self, *args):
        return subprocess.run(["git", *args], cwd=self.root, check=True, capture_output=True, text=True).stdout.strip()

    def commit(self):
        self.git("add", ".")
        self.git("-c", "user.name=CI fixture", "-c", "user.email=ci@example.invalid", "commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")

    def read_diff(self, args, **kwargs):
        return subprocess.run(args, cwd=self.root, check=True, capture_output=True, **kwargs).stdout

    def test_real_documentation_and_mixed_pushes(self):
        (self.root / "README.md").write_text("Updated docs\n", encoding="utf-8")
        docs = self.commit()
        self.assertFalse(should_run("push", {"before": self.initial, "after": docs}))
        (self.root / "app.py").write_text("print('changed')\n", encoding="utf-8")
        mixed = self.commit()
        self.assertTrue(should_run("push", {"before": self.initial, "after": mixed}))

    def test_moving_code_into_documentation_still_runs_tests(self):
        (self.root / "documentation").mkdir()
        self.git("mv", "app.py", "documentation/example.py")
        moved = self.commit()
        self.assertTrue(should_run("push", {"before": self.initial, "after": moved}))

    def test_docs_commit_does_not_hide_earlier_pr_code_changes(self):
        (self.root / "app.py").write_text("print('changed')\n", encoding="utf-8")
        self.commit()
        (self.root / "README.md").write_text("Updated docs\n", encoding="utf-8")
        head = self.commit()
        self.assertTrue(should_run("pull_request", {"pull_request": {
            "base": {"sha": self.initial}, "head": {"sha": head}}}))


if __name__ == "__main__":
    unittest.main()
