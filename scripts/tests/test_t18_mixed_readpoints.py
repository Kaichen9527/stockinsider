"""Mixed-slot controller mechanics against synthetic clone observations."""
import json
import unittest
from contextlib import ExitStack, contextmanager, nullcontext
from types import SimpleNamespace
from unittest.mock import Mock, patch

from deployment.staging.vnext.t17_keyfd import late_stage_credentials, radar_reader_observation
from deployment.staging.vnext.t17_keyfd import t18_broker_transport, t18_runtime_observation
from deployment.staging.vnext.t17_keyfd import t18_receipt
from deployment.staging.vnext.t17_keyfd import t18_same_clone as controller
from deployment.staging.vnext.t17_keyfd.stage_credentials import create_stage_jwt
from deployment.staging.vnext.t17_keyfd.t18_readpoint_diagnostics import ReadpointRejected
from deployment.staging.vnext.t17_keyfd.t18_reader_roles import LAUNCH_DETAIL_ROLE_COUNTS
from test_t18_entry_boundaries import public_exercise


class MixedReadpointTests(unittest.TestCase):
    def setUp(self):
        self.assets = SimpleNamespace(releases=[
            {'sourceCommit': 'a' * 40, 'manifestSha256': '1' * 64},
            {'sourceCommit': 'b' * 40, 'manifestSha256': '2' * 64},
        ])
        self.legacy = {'status': 'OBSERVED_PUBLISHED_SNAPSHOT', 'rowObservation': 'COUNTS_AND_DATES_ONLY',
                       'readOnly': True, 'appAcceptance': False, 'requiredColumns': 11, 'matchingColumns': 11,
                       'missingColumns': 0, 'typeMismatchColumns': 0, 'matchingTables': 2,
                       'homeValidSnapshots': 1, 'dailyValidSnapshots': 1, 'staleSnapshots26h': 2,
                       'missingContentDates': 0, 'oldestContentDate': '2026-09-19', 'newestContentDate': '2026-09-19'}
        self.dates = {key: dict.fromkeys(('contentAsOf', 'publishedAt', 'payloadAsOf'), '2026-09-19T01:00:00Z')
                      for key in ('daily', 'home')}
        run = '00000000-0000-4000-8000-000000000001'
        self.binding = {'rankingRunId': run, 'session': '2026-11-13', 'cutoff': '2026-11-13T13:30:00Z',
                        'headSha256': '0' * 64, 'members': [
                            {'rank': 1, 'symbol': '1111', 'revisionId': run, 'scoreRevision': run,
                             'launchQualificationRevision': run, 'inputHash': 'f' * 64}]}
        self.data = {
            radar_reader_observation.READER_OBSERVATION_SQL: self.legacy,
            controller.DATES_SQL: self.dates,
            controller.LAUNCH_SCHEMA_SQL: True,
            controller.LAUNCH_HEAD_SQL: {'enabled': True, 'session': '2026-11-13', 'ranked': 1, 'valid': True},
            controller.LAUNCH_BINDING_SQL: self.binding,
            controller.LAUNCH_DETAIL_PROJECTION_SQL: dict.fromkeys(controller.LAUNCH_DETAIL_PROJECTION_KEYS, 'PINNED'),
            controller.FINGERPRINT_SQL: dict.fromkeys(('snapshots', 'state', 'constraints'), '1' * 32),
        }
        self.sql = Mock(side_effect=lambda statement: json.dumps(self.data[statement]))
        self.activate = Mock()
        self.app = Mock()
        self.rest = Mock()
        self.stack = ExitStack()
        self.addCleanup(self.stack.close)
        self.roles = self.stack.enter_context(patch.object(controller, 'install_fixed_reader_roles'))

    def run_controller(self):
        return controller.run_fixed_same_clone(self.sql, self.activate, self.app, self.rest, self.assets)

    def test_unregistered_pair_stops_before_either_readpoint(self):
        with self.assertRaisesRegex(controller.FixedRollbackRejected, 'exact_pinned_release_pair_required'):
            self.run_controller()
        self.sql.assert_not_called()
        self.roles.assert_not_called()
        self.activate.assert_not_called()

    def exercise_slots(self, *, wrong_b=False):
        stack = self.stack
        stack.enter_context(patch.object(controller, 'fixed_release_probe_contracts', return_value=('daily', 'launch')))
        stage_secret, token = create_stage_jwt()
        stack.enter_context(patch.object(late_stage_credentials, 'request_fresh_stage', return_value=(stage_secret, token)))
        stack.enter_context(patch.object(t18_broker_transport, 'connect_fixed_app_broker', return_value=nullcontext(self.app)))
        stack.enter_context(patch.object(t18_runtime_observation, 'observe_three_uid_budget'))
        stack.enter_context(patch.object(controller, '_port_closed', return_value=True))
        self.roles.return_value = LAUNCH_DETAIL_ROLE_COUNTS
        scopes = []
        active = []
        broker_slot = []
        expected_scope = (self.binding['rankingRunId'], frozenset({'1111'}))
        @contextmanager
        def proxy(stage_token, *, allow_launch_reads, launch_detail_scope):
            self.assertEqual(stage_token, token)
            self.assertEqual(active, [])
            self.assertEqual(broker_slot, [])
            self.assertEqual(launch_detail_scope, expected_scope if allow_launch_reads else None)
            active.append(allow_launch_reads)
            scopes.append(allow_launch_reads)
            try:
                allowed = 8 if allow_launch_reads else 2
                denied = 6 if len(scopes) == 2 else 0
                yield SimpleNamespace(metrics={'requests': allowed + denied, 'allowedReads': allowed,
                                               'blockedRequests': denied, 'upstreamFailures': 0, 'responseBytes': 100})
            finally:
                active.pop()

        def broker(op, **_):
            if op in ('START_A', 'START_B'):
                self.assertEqual(broker_slot, [])
                launch = op == 'START_B'
                self.assertEqual(active, [launch])
                broker_slot.append(launch)
                return self.assets.releases[int(launch and not wrong_b)]
            broker_slot.clear()
            return {}

        def daily_health(release, dates, deadline, step):
            self.assertEqual(active, [False])
            self.assertEqual(dates, self.dates['daily'])
            daily = public_exercise()['rollback']['steps'][0]
            return {**daily, 'sourceCommit': release['sourceCommit']}

        def launch_health(release, binding, deadline, step):
            self.assertEqual(active, [True])
            self.assertEqual(binding, self.binding)
            return {'sourceCommit': release['sourceCommit'], 'buildId': 'B', 'nextVersion': '16.3.4',
                    'homeStatus': 200, 'staticStatus': 200, 'detailStatus': 200,
                    'staticSha256': '1'*64, 'snapshotSha256': '2'*64, 'detailSha256': '3'*64,
                    'session': binding['session'], 'ranked': len(binding['members'])}

        def read_details(stage_token, binding):
            self.assertEqual(active, [True])
            self.assertEqual(broker_slot, [True])
            self.assertEqual(stage_token, token)
            self.assertEqual(binding, self.binding)
            return dict.fromkeys(controller.LAUNCH_DETAIL_PROJECTION_KEYS, 'BOUND')

        self.app.request.side_effect = broker
        stack.enter_context(patch.object(controller, 'start_fixed_read_proxy', side_effect=proxy))
        stack.enter_context(patch.object(controller, '_health', side_effect=daily_health))
        stack.enter_context(patch.object(controller, '_launch_health', side_effect=launch_health))
        stack.enter_context(patch.object(controller, '_negative_http', return_value={'proxyDenied': 6, 'postgrestDenied': 2}))
        self.reads = stack.enter_context(patch.object(controller, '_read_frozen_launch_detail_proxy', side_effect=read_details))
        fault = stack.enter_context(patch.object(controller, '_http', return_value=(503, {}, b'')))
        try:
            result = self.run_controller()
        finally:
            self.assertEqual(active, [])
            self.assertEqual(broker_slot, [])
            self.assertEqual(stage_secret, bytes(32))
        self.assertEqual(scopes, [False, True, False, True, False])
        self.roles.assert_called_once_with(self.sql, allow_launch_reads=True, allow_launch_detail_reads=True)
        self.reads.assert_called_once()
        fault.assert_called_once_with(3000, 'GET', controller.LAUNCH_API)
        return result

    def test_mixed_sequence_scopes_both_slots_and_projects_the_actual_bindings(self):
        result = self.exercise_slots()
        self.assertEqual(result.pop('candidateDetailHttp'), {'status': 'GAP_DETAIL_SCOPE'})
        self.assertEqual(result['releaseBindings'], self.assets.releases)
        self.assertEqual(result['readerObservation'], self.legacy)
        self.assertEqual(result['launchDetailProxyReads'], dict.fromkeys(controller.LAUNCH_DETAIL_PROJECTION_KEYS, 'BOUND'))
        self.assertEqual(result['proxyMetrics'], {'requests': 28, 'allowedReads': 22, 'blockedRequests': 6,
                                                 'upstreamFailures': 0, 'responseBytes': 500})
        self.assertIsNone(t18_receipt.project_exercise(result))
        with patch.object(t18_receipt, 'fixed_release_probe_contracts', return_value=('daily', 'launch')):
            self.assertEqual(t18_receipt.project_exercise(result), result)

    def test_broker_identity_mismatch_closes_proxy_before_projection_reads(self):
        with self.assertRaises(ReadpointRejected):
            self.exercise_slots(wrong_b=True)
        self.reads.assert_not_called()

    def test_final_recheck_rejects_drift_in_either_readpoint(self):
        for statement, new_value in (
            (controller.DATES_SQL, {**self.dates, 'daily': {**self.dates['daily'], 'publishedAt': '2026-09-20Z'}}),
            (controller.LAUNCH_BINDING_SQL, {**self.binding, 'headSha256': 'e' * 64}),
        ):
            with self.subTest(statement=statement[:20]):
                reads = []
                def query(sql):
                    if sql == statement:
                        reads.append(sql)
                        if len(reads) == 2:
                            return json.dumps(new_value)
                    return json.dumps(self.data[sql])
                self.sql.side_effect = query
                with self.assertRaises(ReadpointRejected) as error:
                    self.exercise_slots()
                self.assertEqual(error.exception.diagnostic['phase'], 'snapshot_final_check')
                self.assertEqual(len(reads), 2)

    def test_both_readpoints_and_all_five_definitions_are_required_before_grants(self):
        cases = (
            (radar_reader_observation.READER_OBSERVATION_SQL, {**self.legacy, 'dailyValidSnapshots': 0, 'staleSnapshots26h': 1}),
            (controller.LAUNCH_SCHEMA_SQL, False),
            (controller.LAUNCH_BINDING_SQL, {**self.binding, 'cutoff': '2026-11-13T13:31:00Z'}),
            (controller.LAUNCH_DETAIL_PROJECTION_SQL,
             {**self.data[controller.LAUNCH_DETAIL_PROJECTION_SQL], 'reportedEps': 'MISSING'}),
        )
        with patch.object(controller, 'fixed_release_probe_contracts', return_value=('daily', 'launch')):
            for statement, value in cases:
                with self.subTest(statement=statement[:20]), patch.dict(self.data, {statement: value}):
                    with self.assertRaises((controller.FixedRollbackRejected, ReadpointRejected)):
                        self.run_controller()
                    self.roles.assert_not_called()
                    self.activate.assert_not_called()
                    self.app.request.assert_not_called()
