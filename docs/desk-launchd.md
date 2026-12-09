# Desk post-close schedule (launchd)

Runs the daily research funnel at **21:35 Asia/Taipei** after each trading day.
The job calls no AI CLI. It runs market ingest, the market call, launched, valuation,
timing and cheap-value, then writes `reports/<date>/`.

Non-trading days (weekends and closures in the official calendar) exit at once and
write nothing. If the stored calendar does not list the holiday yet (first run, or
1 January before the new year's schedule is fetched), the run fetches market data,
sees the closure and stops without writing a report. Source sync is not part of the
scheduled run.

## 1. Generate the plist (does not install anything)

Run this from the clone that will stay on disk (`~/Developer/stockinsider`), not from
a temporary worktree: the plist records the absolute paths of that repository and of
the Node binary. Generate and reinstall it again after moving the repository or
changing Node versions.

```bash
npm run desk -- schedule plist
```

This writes `<DESK_DATA_DIR>/schedule/com.stockinsider.desk.close.plist` and prints
the commands below. `DESK_DATA_DIR` defaults to `/Volumes/1TB_MacBook/04 StockInsider/desk/`.

The schedule is converted from Taipei time to the Mac's local clock when the plist
is generated. If you change the Mac's timezone or move to another DST zone, run
`schedule plist` again and reinstall.

## 2. Install (yours to run)

```bash
cp "<DESK_DATA_DIR>/schedule/com.stockinsider.desk.close.plist" ~/Library/LaunchAgents/com.stockinsider.desk.close.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.stockinsider.desk.close.plist
```

The plist sets `RunAtLoad` to false, so loading it does not start a run.

## 3. Check and uninstall

```bash
launchctl print gui/$(id -u)/com.stockinsider.desk.close     # state, last exit code
launchctl bootout gui/$(id -u)/com.stockinsider.desk.close && rm ~/Library/LaunchAgents/com.stockinsider.desk.close.plist
```

## 4. Where failures go

Everything stays in the private data directory, never in git.

| What | Path (under `DESK_DATA_DIR`) |
|------|------------------------------|
| Last run status (`ok` / failure detail) | `sources/scheduled-close/health.json` |
| Failure log, appended | `logs/scheduled-close.log` |
| launchd stdout / stderr | `logs/launchd-close.out.log`, `logs/launchd-close.err.log` |

A run exits 1 when the funnel throws. Gaps inside a report do not fail the run; they
are listed in the report. A typhoon closure announced on the day itself shows up as a
failed run (missing prices) with no report.

If the external disk is not mounted, none of these files can be written. The only
trace is the last exit code in `launchctl print`.

If the Mac is asleep at 21:35, launchd runs the job on wake. Waking on a trading day
before the close reports the previous session; waking on a non-trading day skips it,
so run `npm run desk -- run` yourself to fill that day.

## 5. Secrets

The plist contains no tokens. If you use a FinMind fallback token, put it in a
`launchd` `EnvironmentVariables` entry yourself. Do not commit it, and do not paste
it into logs.

## Manual run

```bash
npm run desk -- schedule close   # same code path as launchd; skips non-trading days
```
