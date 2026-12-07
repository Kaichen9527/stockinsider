"""The secretless pull_request workflow must run when a tested input changes."""
from fnmatch import fnmatchcase
from pathlib import Path
import re
import unittest

from deployment.staging.vnext.t17_keyfd import historical_check_profiles as profiles
from deployment.staging.vnext.t17_keyfd import portable_restore_engine as engine
from deployment.staging.vnext.t17_keyfd import portable_sql_fixture_adapter as adapter
from deployment.staging.vnext.t17_keyfd import t18_core_migration_rehearsal as core

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = (ROOT / '.github/workflows/staging-rehearsal-tests.yml').read_text()


class RehearsalWorkflowTests(unittest.TestCase):
    def test_every_tested_input_triggers_the_workflow(self):
        block = re.search(r'^    paths:\n((?:      - .*\n)+)', WORKFLOW, re.MULTILINE)
        patterns = re.findall(r"- '([^']+)'", block.group(1))
        inputs = [relative for relative, _ in (*profiles.SOURCE_PINS, *adapter.PINNED)]
        inputs += [engine.HISTORICAL, 'migrations/' + core._CORE_NAME, 'migrations/' + core._LEGACY_NAME]
        entries = sorted(path.relative_to(ROOT).as_posix() for path in (ROOT / 'scripts').glob('staging_*.py'))
        self.assertTrue(entries)
        missed = [path for path in inputs + entries
                  if not any(fnmatchcase(path, pattern) for pattern in patterns)]
        self.assertEqual(missed, [])

    def test_the_workflow_runs_candidate_code_without_authority(self):
        self.assertIn('\npermissions:\n  contents: read\n', WORKFLOW)
        self.assertIn('persist-credentials: false', WORKFLOW)
        for forbidden in ('pull_request_target', 'self-hosted', 'secrets.', ': write'):
            self.assertNotIn(forbidden, WORKFLOW)


if __name__ == '__main__':
    unittest.main()
