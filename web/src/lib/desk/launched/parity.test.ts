/**
 * The desk's breakout, closing-hold and MA20 arithmetic must agree with
 * `vnext/launch-patterns.ts`. It skips where that module cannot load.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateLaunch } from './detect.ts';
import { flatRows, setBar } from './fixtures.test-fixture.ts';

const original = await import('../../vnext/launch-patterns.ts').catch(() => null);

/** The desk stores prices rounded to four decimals. */
const close = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-4, `${a} != ${b}`);

type Rows = ReturnType<typeof flatRows>;

/** The same quotes wrapped in the offline-fixture inputs the original expects. */
function observe(rows: Rows, breakout?: { index: number; level: number }) {
  const latest = rows.at(-1)!.date;
  const revision = 'parity';
  const at = (date: string, time: string) => `${date}T${time}:00+08:00`;
  return original!.launchPatternFixture({
    cutoff: at(latest, '21:30'),
    market: 'TWSE',
    history: {
      notEntryAuthority: true, nextSessionAuthority: false, completedSessions: rows.map((row) => row.date),
      bars: rows.map(({ date, price }, i) => ({
        session: date, open: price.open!, high: price.high!, low: price.low!, close: price.close!, rawClose: price.close!, volume: price.volume,
        sourceRef: `p${i}`, observationId: `o${i}`, sourceTimestamp: at(date, '14:00'), recordedAt: at(date, '14:01'), availableAt: at(date, '14:02'),
        sourceUrl: 'https://www.twse.com.tw/',
      })),
      priceBasis: { status: 'verified', kind: 'adjusted_to_signal_session', anchorSession: latest, adjustmentVersion: '1', adjustmentEvidenceHash: 'a'.repeat(64) },
      sourceDatasetRevision: revision, availableAt: at(latest, '14:02'), missingData: [],
    },
    calendar: { completeness: 'complete_fixture', revisionId: revision, availableAt: at(latest, '14:00'), sessions: rows.map((row) => ({ session: row.date, closeAt: at(row.date, '13:30') })) },
    volumeBasis: { status: 'comparable_fixture', revisionId: revision, sourceDatasetRevision: revision, availableAt: at(latest, '14:02'), fromSession: rows[0].date, throughSession: latest },
    originalBreakout: breakout && {
      session: rows[breakout.index].date, level: breakout.level, revisionId: revision, availableAt: at(rows[breakout.index].date, '14:02'),
      priceScale: 'unchanged_fixture', comparedSourceDatasetRevision: revision,
    },
  });
}

test('desk launch arithmetic agrees with launch-patterns.ts', { skip: original ? false : 'launch-patterns.ts cannot load here' }, () => {
  for (const volume of [1_399_999, 1_400_000]) {
    const rows = flatRows(80);
    setBar(rows, 79, { close: 101, volume });
    const theirs = observe(rows).breakout;
    const mine = evaluateLaunch(rows, rows.slice(-10).map((row) => row.date));
    assert.equal(theirs.matches, mine.breakout !== null, `volume ${volume}`);
    if (mine.breakout) {
      close(theirs.prior25High!, mine.breakout.price);
      close(theirs.volumeRatio!, mine.breakout.volumeRatio);
    }
  }

  for (const holdClose of [99.9, 100, 118]) {
    const rows = flatRows(80);
    setBar(rows, 76, { close: 105, volume: 1_400_000 });
    for (let i = 77; i < 80; i += 1) setBar(rows, i, { close: holdClose, low: 99 });
    const theirs = observe(rows, { index: 76, level: 100 });
    const mine = evaluateLaunch(rows, rows.slice(-10).map((row) => row.date));
    assert.equal(theirs.originalBreakout!.closesAtOrAboveLevel, mine.hold.points! > 0, `hold at ${holdClose}`);
    close(theirs.trend.ma20!, mine.ma20!);
    assert.equal(theirs.waiting.ma20Overheated, mine.waits.includes('wait: above_ma20'));
    assert.equal(theirs.waiting.breakoutOverheated, mine.waits.includes('wait: above_breakout'));
    // The original leaves the hold unresolved; this is the #412 P1-1 gap the desk closes.
    assert.equal(theirs.holdsOriginalBreakout, null);
  }
});
