import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

from scripts import prepare_local_qa


class PrepareLocalQATest(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.workdir = self.root / ".secrets" / "mvp-qa"
        source = self.root / "supabase"
        source.mkdir()
        self.config = source / "config.toml"
        self.config.write_text('project_id = "FinalProject"\n[api]\nport = 54321\n[db]\nport = 54322\n',
                               encoding="utf-8")
        for name in ("migrations", "tests"):
            (source / name).mkdir()
            (source / name / "fixture.sql").write_text("-- local fixture\n", encoding="utf-8")
        replacement = patch.multiple(prepare_local_qa, ROOT=self.root, WORKDIR=self.workdir)
        replacement.start()
        self.addCleanup(replacement.stop)

    def test_refuses_to_overwrite_another_projects_configuration(self):
        target = self.workdir / "supabase" / "config.toml"
        target.parent.mkdir(parents=True)
        original = 'project_id = "existing-local-data"\n'
        target.write_text(original, encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "another Supabase project"):
            prepare_local_qa.prepare()
        self.assertEqual(target.read_text(encoding="utf-8"), original)
        self.assertFalse((target.parent / "migrations").exists())

    def test_requires_review_if_source_ports_no_longer_match_the_isolated_mapping(self):
        self.config.write_text(self.config.read_text(encoding="utf-8").replace("54321", "60001"),
                               encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "Source configuration changed"):
            prepare_local_qa.prepare()
        self.assertFalse(self.workdir.exists())

    def test_refuses_an_output_directory_outside_the_checkouts_ignored_directory(self):
        target = self.root / "some-other-project"
        with patch.object(prepare_local_qa, "WORKDIR", target):
            with self.assertRaisesRegex(ValueError, "inside this checkout"):
                prepare_local_qa.prepare()
        self.assertFalse(target.exists())
