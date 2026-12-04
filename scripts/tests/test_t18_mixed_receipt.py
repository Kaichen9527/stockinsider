"""Sanitized receipt projection for a synthetic daily A / launch B rehearsal."""
from copy import deepcopy
import unittest
from unittest.mock import patch

from deployment.staging.vnext.t17_keyfd import t18_receipt as receipt
from deployment.staging.vnext.t17_keyfd.stage_next_rollback import _release_receipt_fields
from deployment.staging.vnext.t17_keyfd.t18_release_assets import LAUNCH_RELEASE_PINS, RELEASE_PINS
from deployment.staging.vnext.t17_keyfd.t18_launch_detail_projections import DETAIL_PROJECTION_KEYS
from deployment.staging.vnext.t17_keyfd.t18_reader_roles import LAUNCH_DETAIL_ROLE_COUNTS
from test_t18_entry_boundaries import public_exercise


def mixed_exercise():
    legacy = public_exercise()
    a = legacy['rollback']['steps'][0]
    b = {'sourceCommit': 'e' * 40, 'buildId': 'public-launch',
         'nextVersion': '16.3.4', 'homeStatus': 200, 'detailStatus': 200, 'staticStatus': 200,
         'staticSha256': 'c' * 64, 'snapshotSha256': 'd' * 64, 'detailSha256': 'e' * 64,
         'session': '2026-11-13', 'ranked': 1}
    reads = dict.fromkeys(DETAIL_PROJECTION_KEYS, 'BOUND')
    reads['reviewedFalsifier'] = 'NO_DATA'
    return {'status': 'FIXED_MIXED_RELEASE_ROLLBACK_VERIFIED', 'snapshotDataAndConstraintBitsUnchanged': True,
            'postgrestAcceptance': 'FIXED_MIXED_READER_ONLY', 'nextRollback': 'FIXED_MIXED_PAIR_VERIFIED',
            'namespaceKernelCookiesMatched': True, 'threeDistinctOsUidsObserved': True,
            'ownedListenersClosed': True, 'hostUnitCleanup': 'HOST_REQUIRED',
            'readerObservation': legacy['readerObservation'],
            'launchReadpoint': {'status': 'FROZEN_RANK_ROWS_OBSERVED', 'session': b['session'], 'ranked': 1},
            'releaseBindings': [{'sourceCommit': a['sourceCommit'], 'manifestSha256': 'a' * 64},
                                {'sourceCommit': b['sourceCommit'], 'manifestSha256': 'b' * 64}],
            'launchDetailProjections': dict.fromkeys(DETAIL_PROJECTION_KEYS, 'PINNED'),
            'launchDetailProxyReads': reads, 'readerRoleChecks': dict(LAUNCH_DETAIL_ROLE_COUNTS),
            'negativeHttpChecks': {'proxyDenied': 6, 'postgrestDenied': 2},
            'proxyMetrics': {'requests': 20, 'allowedReads': 14, 'blockedRequests': 6,
                             'upstreamFailures': 0, 'responseBytes': 14000},
            'rollback': {'sequence': 'A_B_A', 'steps': [a, b, a], 'recovered': a,
                         'faultHealthFailed': True, 'automaticRollback': 'A'}}


class MixedReceiptTests(unittest.TestCase):
    def test_release_envelope_reports_only_the_exercised_assets(self):
        mixed = mixed_exercise()
        gap = {'status': 'GAP_DETAIL_SCOPE'}
        fields = _release_receipt_fields(mixed, gap)
        self.assertEqual(fields['fixedManifestBindings'], mixed['releaseBindings'])
        self.assertEqual(fields['stockDetailAcceptance'], 'FIXED_LAUNCH_B_RANKING_AND_REVISION_BOUND')
        self.assertEqual(fields['status'], 'DB_VERIFIED_FIXED_T18_EXERCISED')
        for status, pins, expected_status in (
            ('FIXED_OLD_RELEASE_DAILY_ROLLBACK_VERIFIED', RELEASE_PINS, 'DB_VERIFIED_FIXED_T18_EXERCISED'),
            ('FIXED_LAUNCH_RELEASE_ROLLBACK_VERIFIED', LAUNCH_RELEASE_PINS, 'DB_VERIFIED_FIXED_T18_EXERCISED'),
            ('GAP_GENUINE_SNAPSHOT_OR_SCHEMA', RELEASE_PINS, 'DB_VERIFIED_T18_GAP'),
            ('LAUNCH_CLONE_READPOINT_ONLY', LAUNCH_RELEASE_PINS, 'DB_VERIFIED_T18_GAP'),
        ):
            with self.subTest(status=status):
                fields = _release_receipt_fields({'status': status}, gap)
                self.assertEqual(fields['fixedManifestBindings'],
                                 [{'sourceCommit': c, 'manifestSha256': h} for c, h in pins])
                self.assertEqual(fields['status'], expected_status)

    def test_only_an_independently_admitted_pair_and_both_readpoints_can_project(self):
        result = mixed_exercise()
        self.assertIsNone(receipt.project_exercise(result))
        with patch.object(receipt, 'fixed_release_probe_contracts', return_value=('daily', 'launch')) as match:
            self.assertEqual(receipt.project_exercise(result), result)
            match.assert_called_once_with(result['releaseBindings'])
            for key in ('launchDetailProxyReads', 'launchDetailProjections', 'readerObservation', 'releaseBindings'):
                with self.subTest(key=key):
                    self.assertIsNone(receipt.project_exercise({k: v for k, v in result.items() if k != key}))
            changes = [
                (('releaseBindings', 0, 'extra'), 'PUBLIC_FIXTURE'),
                (('readerObservation', 'homeValidSnapshots'), 0),
                (('launchDetailProjections', 'reportedEps'), 'MISSING'),
                (('launchDetailProxyReads', 'reportedEps'), 'MISSING'),
                (('rollback', 'steps', 0), result['rollback']['steps'][1]),
                (('rollback', 'steps', 1, 'sourceCommit'), result['releaseBindings'][0]['sourceCommit']),
                (('rollback', 'steps', 1, 'session'), '2026-11-12'),
                (('rollback', 'steps', 1, 'ranked'), 2),
                (('rollback', 'steps', 2), {**result['rollback']['steps'][0], 'dailySha256': '0' * 64}),
                (('rollback', 'recovered'), {**result['rollback']['steps'][0], 'buildId': 'other-a'}),
            ]
            for path, replacement in changes:
                with self.subTest(path=path):
                    mutated = deepcopy(result)
                    item = mutated
                    for part in path[:-1]:
                        item = item[part]
                    item[path[-1]] = replacement
                    self.assertIsNone(receipt.project_exercise(mutated))
        with patch.object(receipt, 'fixed_release_probe_contracts', return_value=('launch', 'launch')):
            self.assertIsNone(receipt.project_exercise(result))


if __name__ == '__main__':
    unittest.main()
