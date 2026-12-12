/**
 * The seven `/desk` tabs. Every value comes from the stored report or debate
 * record; anything missing renders as a named gap (`<Gap>`), never a number.
 */
import type { DeskReport, ReportEntry, SourceMention, Valuation } from '@/lib/desk/core/types';
import { debateStatus, type DebateRunRecord, type LatestDebate } from '@/lib/desk/debate/record';
import {
  dateOf,
  EXPOSURE_TEXT,
  mentionFeed,
  mentionsBySource,
  number,
  percent,
  SCENARIO_TEXT,
  sumUsage,
  TIMING_GROUP_TEXT,
  TIMING_NAME_TEXT,
  TRIGGER_TEXT,
  VALUATION_NULL_TEXT,
  VERDICT_TEXT,
  WATCH_REASON_TEXT,
} from '@/lib/desk/page/view';
import { Badge, Card, Empty, ExternalLink, Gap, H2, H3, TableWrap, Value } from './ui';

const GATE_TEXT: Record<string, string> = {
  launched: '未發動',
  valuation: '估值無法計算',
  valuation_gate: '基準上檔未達門檻',
  timing: '技術面歷史不足',
  tradable: '處置／暫停交易／無成交',
  rank: '名額之外',
};

const list = <T,>(value: readonly T[] | null | undefined): readonly T[] => value ?? [];

function Trigger({ entry }: { entry: Pick<ReportEntry, 'launchTrigger'> }) {
  return entry.launchTrigger ? (
    <span>
      {TRIGGER_TEXT[entry.launchTrigger.type] ?? entry.launchTrigger.type}（{entry.launchTrigger.date}）
    </span>
  ) : (
    <Gap>發動觸發未記錄</Gap>
  );
}

function Mentions({ mentions, emptyText = '近 30 日無來源提及' }: { mentions: readonly SourceMention[] | undefined; emptyText?: string }) {
  const rows = [...list(mentions)].sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  if (!rows.length) return <Gap>{emptyText}</Gap>;
  return (
    <ul className="space-y-1 text-sm">
      {rows.map((mention, i) => (
        <li key={`${mention.source}-${mention.publishedAt}-${i}`} className="flex flex-wrap gap-x-2">
          <span className="font-medium">{mention.source}</span>
          <Value value={dateOf(mention.publishedAt)} gap="發布日期未記錄" />
          {mention.url ? <ExternalLink href={mention.url}>原文</ExternalLink> : null}
        </li>
      ))}
    </ul>
  );
}

// ───────────────────────── 大盤 ─────────────────────────

export function MarketTab({ report }: { report: DeskReport }) {
  const exposure = report.exposure;
  const f = report.funnel;
  return (
    <div className="space-y-4">
      <Card aria-labelledby="desk-exposure">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 id="desk-exposure" className="text-lg font-semibold">大盤判斷：{EXPOSURE_TEXT[exposure?.level ?? 'unknown']}</h2>
          {exposure && exposure.level !== 'unknown' ? (
            <span className="text-sm text-stone-600 dark:text-stone-300">
              信心 {Math.round(exposure.confidence * 100)}%｜總分 {exposure.score ?? '—'}（規則分數，不是機率）
            </span>
          ) : (
            <Gap>核心價量資料缺漏，無法判斷</Gap>
          )}
        </div>
        {exposure?.level === 'cash' ? <p className="mt-2 font-semibold text-rose-700 dark:text-rose-300">⚠ 不建議新增部位：大盤判斷為空手，Top 10 僅供參考。</p> : null}
        <ul aria-label="大盤因子" className="mt-3 divide-y divide-[var(--line)] text-sm">
          <li aria-hidden="true" className="hidden py-1.5 font-medium text-stone-600 sm:grid sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_7rem_minmax(0,1.4fr)] sm:gap-3 dark:text-stone-300">
            <span>因子</span><span>讀數</span><span>日期</span><span>貢獻</span>
          </li>
          {list(exposure?.factors).map((factor) => (
            <li key={factor.factor} data-factor={factor.factor} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-0.5 py-2 sm:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)_7rem_minmax(0,1.4fr)]">
              <span className="break-all font-medium">{factor.factor}</span>
              <span className="text-right sm:order-none sm:text-left">{factor.gap ? <Gap>{factor.gap.reason}</Gap> : String(factor.value ?? '—')}</span>
              <span className="whitespace-nowrap text-stone-600 dark:text-stone-300">{factor.gap && !factor.date ? '—' : <Value value={factor.date} gap="無日期" />}</span>
              <span className="text-right sm:text-left">{factor.gap ? '—' : `${factor.points != null ? `${factor.points > 0 ? '+' : ''}${factor.points} ` : ''}${factor.contribution ?? ''}`}</span>
            </li>
          ))}
        </ul>
      </Card>

      <Card aria-labelledby="desk-funnel">
        <h2 id="desk-funnel" className="text-lg font-semibold">漏斗</h2>
        <p className="mt-2 text-sm leading-relaxed">
          掃描 {f?.scanned ?? '—'} → 已發動 {f?.launched ?? '—'} → 可估值 {f?.valued ?? '—'} → 過估值門檻 {f?.passedValuationGate ?? '—'} → 可排序 {f?.timed ?? '—'} → 可交易 {f?.tradable ?? '—'} → 入榜 {f?.listed ?? '—'}
        </p>
        {report.shortfall ? <p className="mt-2 text-sm text-amber-800 dark:text-amber-200">{report.shortfall}</p> : null}
        <dl className="mt-3 grid grid-cols-2 gap-2 text-sm sm:grid-cols-3">
          {Object.entries(report.excludedByGate ?? {}).map(([gate, count]) => (
            <div key={gate} className="rounded-lg border border-[var(--line)] px-2 py-1">
              <dt className="text-stone-600 dark:text-stone-300">{GATE_TEXT[gate] ?? gate}</dt>
              <dd className="font-semibold">排除 {count}</dd>
            </div>
          ))}
        </dl>
      </Card>

      <Card aria-labelledby="desk-moves">
        <h2 id="desk-moves" className="text-lg font-semibold">進退榜</h2>
        <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">
          {report.previousDate ? `比對 ${report.previousDate} 快照` : '首份快照：沒有更早的快照可比對'}
        </p>
        <ul className="mt-2 space-y-1 text-sm">
          {list(report.entered).map((member) => (
            <li key={`in-${member.symbol}`}><Badge tone="good">進榜</Badge> {member.symbol} {member.name ?? ''}（第 {member.rank} 名，{member.since}）</li>
          ))}
          {list(report.exited).map((member) => (
            <li key={`out-${member.symbol}`}><Badge tone="bad">退榜</Badge> {member.symbol} {member.name ?? ''}（{member.since} 進榜，{member.exitedOn} 退榜）：{member.reason.replace(/^退榜：/u, '')}</li>
          ))}
          {report.previousDate && !list(report.entered).length && !list(report.exited).length ? <li>與前一份快照相同，無進退榜。</li> : null}
        </ul>
      </Card>

      <Card aria-labelledby="desk-gaps">
        <h2 id="desk-gaps" className="text-lg font-semibold">資料缺口（{list(report.gaps).length}）與輸入</h2>
        {list(report.gaps).length ? (
          <ul className="mt-2 space-y-1 text-sm">
            {list(report.gaps).map((gap, i) => (
              <li key={`${gap.dataset}-${i}`}><Gap>{gap.dataset}：{gap.reason}{gap.lastSeen ? `（最後可用 ${gap.lastSeen}）` : ''}</Gap></li>
            ))}
          </ul>
        ) : <Empty>本日無資料缺口。</Empty>}
        <div className="mt-3">
          <TableWrap label="輸入步驟">
            <thead><tr><th>步驟</th><th>交易日</th><th>政策</th><th>產生</th></tr></thead>
            <tbody>
              {Object.entries(report.inputs ?? {}).map(([step, input]) => (
                <tr key={step}>
                  <td>{step}</td>
                  {input ? (<><td className="whitespace-nowrap">{input.tradingDate}</td><td className="break-all">{input.policyVersion}</td><td>{input.generatedAt.slice(0, 16).replace('T', ' ')}</td></>) : (<td colSpan={3}><Gap>本日未產出</Gap></td>)}
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </div>
      </Card>
    </div>
  );
}

// ───────────────────────── Top 10 ─────────────────────────

function ValuationBlock({ valuation, nullReason }: { valuation: Valuation | null; nullReason?: string }) {
  if (!valuation) return <Gap>估值無法計算：{VALUATION_NULL_TEXT[nullReason ?? ''] ?? nullReason ?? '原因未記錄'}</Gap>;
  const eps = valuation.eps;
  return (
    <div className="space-y-2">
      <TableWrap label="估值三情境">
        <thead><tr><th>情境</th><th>EPS</th><th>本益比</th><th>目標價</th><th>上檔</th></tr></thead>
        <tbody>
          {list(valuation.scenarios).map((s) => (
            <tr key={s.scenario}>
              <td>{SCENARIO_TEXT[s.scenario] ?? s.scenario}</td>
              <td><Value value={number(s.eps)} gap="EPS" /></td>
              <td><Value value={number(s.pe, 1)} gap="本益比" /></td>
              <td><Value value={number(s.target)} gap="目標價" /></td>
              <td><Value value={percent(s.upside)} gap="上檔" /></td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-2 [&_dt]:text-stone-600 dark:[&_dt]:text-stone-300">
        <div data-testid="forward-pe">
          <dt>Forward P/E（收盤 ÷ 預估 EPS）</dt>
          <dd>
            {valuation.forwardPe
              ? <>{number(valuation.forwardPe.base)}（{valuation.forwardPe.formula}；保守 {number(valuation.forwardPe.bear)} / 樂觀 {number(valuation.forwardPe.bull)}）</>
              : <Gap>Forward P/E 未記錄</Gap>}
          </dd>
        </div>
        <div><dt>前瞻 EPS 類別</dt><dd>{valuation.epsClass === 'system' ? <Badge tone="warn">系統估算</Badge> : valuation.epsClass === 'sourced' ? <Badge tone="good">可溯源定錨／券商</Badge> : <Gap>類別未記錄</Gap>}</dd></div>
        <div><dt>EPS 期間</dt><dd><Value value={eps?.period ?? null} gap="EPS 期間" /></dd></div>
        <div><dt>EPS 依據</dt><dd>{valuation.epsSource}（{eps ? `${eps.kind === 'source' ? '來源' : '機械'}：${eps.origin}，${eps.basis}，${eps.period}` : <Gap>EPS 輸入明細未記錄</Gap>}）</dd></div>
        <div><dt>EPS 日期</dt><dd><Value value={eps?.date ?? valuation.epsDate} gap="EPS 日期" /></dd></div>
        <div><dt>引用</dt><dd>{eps?.citation ? <ExternalLink href={eps.citation}>{eps.citation}</ExternalLink> : <Gap>無引用</Gap>}</dd></div>
        {eps?.quote ? <div><dt>引文</dt><dd>「{eps.quote}」</dd></div> : null}
        <div><dt>本益比帶（自身月底）</dt><dd>P25 {number(valuation.peBand?.p25, 1) ?? '—'} / P50 {number(valuation.peBand?.p50, 1) ?? '—'} / P75 {number(valuation.peBand?.p75, 1) ?? '—'}（{valuation.peBand?.sampleSize ?? 0} 個樣本，{valuation.peBandRange?.from}~{valuation.peBandRange?.to}）</dd></div>
        <div><dt>收盤／門檻</dt><dd>收盤 {number(valuation.close)}；基準上檔 {percent(valuation.baseUpside)}（門檻 {percent(valuation.gate, 0)}）</dd></div>
        {eps?.shares ? <div><dt>股數</dt><dd>{eps.shares.count.toLocaleString('en-US')}（{eps.shares.period}）</dd></div> : null}
      </dl>
      {eps?.system ? (
        <div className="space-y-1 text-sm" data-testid="system-estimate">
          <p><Badge tone="warn">{eps.system.label}</Badge> {eps.system.formula}</p>
          <p>截止日 {eps.system.cutoff}；最近財報期末 {eps.system.latestReportedPeriodEnd}；使用 {eps.system.factsUsed} 筆財報事實，截止後發布而排除 {eps.system.factsExcludedAfterCutoff} 筆；重算指紋 {eps.system.fingerprint.slice(0, 12)}</p>
          {list(eps.system.assumptions).length ? (
            <ul className="list-disc pl-5">
              {eps.system.assumptions.map((a) => <li key={a.key}>{a.key}：保守 {number(a.scenarios.bear, 4)} / 基準 {number(a.scenarios.base, 4)} / 樂觀 {number(a.scenarios.bull, 4)}（{a.basis}）</li>)}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function TimingBlock({ entry }: { entry: ReportEntry }) {
  const components = list(entry.timing);
  if (!components.length) return <Gap>技術分項未計算</Gap>;
  return (
    <div className="space-y-2">
      <p className="text-sm">
        時機分 <strong>{entry.timingScore ?? '—'}</strong>
        {entry.timingMaxAvailable != null ? ` / 可得上限 ${entry.timingMaxAvailable}` : ''}
        {components.some((c) => c.points === null) ? '（有缺口，權重不重分配）' : ''}
      </p>
      <TableWrap label={`${entry.symbol} 技術分項`}>
        <thead><tr><th>分項</th><th>讀數</th><th className="whitespace-nowrap">得分</th></tr></thead>
        <tbody>
          {components.map((c) => (
            <tr key={c.name}>
              <td>
                {TIMING_NAME_TEXT[c.name] ?? c.name}
                {c.group ? <span className="ml-1 text-xs text-stone-500 dark:text-stone-400">{TIMING_GROUP_TEXT[c.group] ?? c.group}</span> : null}
              </td>
              <td>{c.points === null ? <Gap>{c.gap?.reason ?? '資料不足'}{c.gap?.lastSeen ? `（最後可用 ${c.gap.lastSeen}）` : ''}</Gap> : (c.detail ?? String(c.rawValue ?? '—'))}</td>
              <td className="whitespace-nowrap">{c.points === null ? '—' : `${c.points}${c.maxPoints != null ? ` / ${c.maxPoints}` : ''}`}</td>
            </tr>
          ))}
        </tbody>
      </TableWrap>
    </div>
  );
}

function DebateBlock({ entry, latest }: { entry: ReportEntry; latest: ReadonlyMap<string, LatestDebate> }) {
  const status = debateStatus(entry, latest);
  if (status.state === 'none') return <Gap>尚未辯論（辯論需手動觸發）</Gap>;
  const verdict = status.result.verdict;
  return (
    <div className="space-y-1 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={verdict === 'keep' ? 'good' : verdict === 'veto' ? 'bad' : 'warn'}>{VERDICT_TEXT[verdict] ?? verdict}</Badge>
        <span>辯論於 {dateOf(status.runAt) ?? status.runAt}（讀 {status.result.reportDate} 日報）</span>
      </p>
      {status.state === 'inputs_changed' ? <p className="font-medium text-amber-800 dark:text-amber-200">⚠ 輸入已在上次辯論後變更（不會自動重跑）</p> : null}
      {list(status.result.reasons).length ? <ul className="list-disc pl-5">{status.result.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul> : null}
      {list(status.result.citationMismatches).length ? <p className="text-rose-700 dark:text-rose-300">引用不符：{status.result.citationMismatches!.join('、')}</p> : null}
    </div>
  );
}

function Top10Card({ entry, latest }: { entry: ReportEntry; latest: ReadonlyMap<string, LatestDebate> }) {
  return (
    <Card data-testid={`top10-${entry.symbol}`} aria-labelledby={`top10-${entry.symbol}-title`}>
      <header className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id={`top10-${entry.symbol}-title`} className="text-lg font-semibold">
          {entry.rank}. {entry.symbol} {entry.name}
          <span className="ml-1 text-sm font-normal text-stone-600 dark:text-stone-300">（{entry.board}）</span>
        </h2>
        {entry.referenceOnly ? <Badge tone="bad">僅供參考</Badge> : null}
        {entry.since ? <span className="text-sm text-stone-600 dark:text-stone-300">在榜自 {entry.since}</span> : null}
        {list(entry.flags).map((flag) => <Badge key={flag} tone="warn">{flag}</Badge>)}
      </header>
      <div className="mt-3 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="space-y-2" data-section="trigger">
          <H3>發動觸發</H3>
          <Trigger entry={entry} />
        </div>
        <div className="space-y-2" data-section="plan">
          <H3>參考進場區與停損（研究參考，非指令）</H3>
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <span>進場區 <Value value={entry.entryZone ? `${number(entry.entryZone.low)} ~ ${number(entry.entryZone.high)}` : null} gap="進場區無法計算（技術資料不足）" /></span>
            <span>停損 <Value value={entry.stop ? `${number(entry.stop.price)}（ATR ${number(entry.stop.atr)}）` : null} gap="停損無法計算（ATR 不足）" /></span>
          </p>
        </div>
        <div className="space-y-2 lg:col-span-2" data-section="valuation">
          <H3>估值三情境與輸入</H3>
          <ValuationBlock valuation={entry.valuation} nullReason={entry.valuationNullReason} />
        </div>
        <div className="space-y-2 lg:col-span-2" data-section="timing">
          <H3>技術分項</H3>
          <TimingBlock entry={entry} />
        </div>
        <div className="space-y-2" data-section="mentions">
          <H3>來源提及</H3>
          <Mentions mentions={entry.mentions} />
        </div>
        <div className="space-y-2" data-section="debate">
          <H3>辯論結論</H3>
          <DebateBlock entry={entry} latest={latest} />
        </div>
      </div>
      {list(entry.reasons).length ? (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-stone-600 dark:text-stone-300">入榜理由</summary>
          <ul className="mt-1 list-disc pl-5">{entry.reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul>
        </details>
      ) : null}
    </Card>
  );
}

export function Top10Tab({ report, latest }: { report: DeskReport; latest: ReadonlyMap<string, LatestDebate> }) {
  const top = list(report.top10);
  return (
    <div className="space-y-4">
      {report.referenceOnly ? <p className="rounded-xl border border-rose-500/50 bg-rose-50 p-3 font-semibold text-rose-800 dark:bg-rose-950/50 dark:text-rose-200">⚠ 大盤判斷為空手：以下名單僅供參考，不建議新增部位。</p> : null}
      {report.shortfall ? <p className="text-sm text-amber-800 dark:text-amber-200">{report.shortfall}</p> : null}
      {top.length ? top.map((entry) => <Top10Card key={entry.symbol} entry={entry} latest={latest} />) : <Card><Empty>今日沒有股票通過全部關卡。</Empty></Card>}
    </div>
  );
}

// ───────────────────────── 便宜價值 ─────────────────────────

export function CheapValueTab({ report }: { report: DeskReport }) {
  if (report.inputs?.cheapValue === null) return <Card><Gap>便宜價值本日未產出（見大盤分頁的資料缺口）</Gap></Card>;
  const rows = list(report.cheapValue);
  return (
    <Card aria-labelledby="desk-cheap">
      <h2 id="desk-cheap" className="text-lg font-semibold">便宜價值（不要求已發動，不進 Top 10）</h2>
      {rows.length ? (
        <div className="mt-3">
          <TableWrap label="便宜價值">
            <thead><tr><th>股票</th><th>本益比</th><th>自身 P25（樣本）</th><th>已發動</th><th>理由</th></tr></thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.symbol} data-testid={`cheap-${row.symbol}`}>
                  <td>{row.symbol} {row.name}<span className="text-stone-500">（{row.board}）</span></td>
                  <td><Value value={number(row.pe, 1)} gap="本益比" /></td>
                  <td>{row.peBand ? `${number(row.peBand.p25, 1)}（${row.peBand.sampleSize}）` : <Gap>本益比帶樣本不足</Gap>}</td>
                  <td>{row.launched === null ? <Gap>無法判斷</Gap> : row.launched ? '是' : '否'}</td>
                  <td><ul className="list-disc pl-4">{list(row.reasons).map((reason) => <li key={reason}>{reason}</li>)}</ul></td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </div>
      ) : <Empty>今日沒有符合條件的股票。</Empty>}
    </Card>
  );
}

// ───────────────────────── 觀察名單 ─────────────────────────

export function WatchlistTab({ report }: { report: DeskReport }) {
  const rows = list(report.watchlist);
  return (
    <Card aria-labelledby="desk-watch">
      <h2 id="desk-watch" className="text-lg font-semibold">觀察名單（尚未發動，或已發動但缺可核實的前瞻 EPS）</h2>
      {rows.length ? (
        <ul className="mt-3 divide-y divide-[var(--line)]">
          {rows.map((row) => (
            <li key={`${row.kind ?? 'unlaunched'}-${row.symbol}`} className="space-y-1 py-2" data-testid={`watch-${row.symbol}`}>
              <p className="font-medium">{row.symbol} {row.name ?? <Gap>無價格資料，名稱未知</Gap>}</p>
              {row.kind === 'forward_eps_missing' ? (
                <>
                  <p className="text-sm"><Badge tone="warn">待補前瞻 EPS</Badge> 已發動（{row.addedOn}），不進正式榜單</p>
                  <p className="text-sm"><Gap>待補原因：{VALUATION_NULL_TEXT[row.reason] ?? row.reason}</Gap></p>
                  {row.missingInput ? <p className="text-sm">缺：{row.missingInput}</p> : null}
                </>
              ) : (
                <p className="text-sm">未發動原因：{WATCH_REASON_TEXT[row.reason] ?? row.reason}；觀察自 {row.addedOn}</p>
              )}
              {row.kind === 'forward_eps_missing' ? null : <Mentions mentions={row.mentions} emptyText="來源提及已過期" />}
            </li>
          ))}
        </ul>
      ) : <Empty>無。</Empty>}
    </Card>
  );
}

// ───────────────────────── 純動能候補 ─────────────────────────

export function MomentumTab({ report }: { report: DeskReport }) {
  const rows = list(report.momentumOnly);
  return (
    <Card aria-labelledby="desk-momentum">
      <h2 id="desk-momentum" className="text-lg font-semibold">純動能候補（已發動、估值無法計算，不進 Top 10）</h2>
      {rows.length ? (
        <ul className="mt-3 divide-y divide-[var(--line)]">
          {rows.map((row) => (
            <li key={row.symbol} className="space-y-1 py-2" data-testid={`momentum-${row.symbol}`}>
              <p className="font-medium">{row.symbol} {row.name}<span className="text-sm font-normal text-stone-500">（{row.board}）</span></p>
              <p className="text-sm">發動：<Trigger entry={row} /></p>
              <p className="text-sm"><Gap>估值無法計算：{VALUATION_NULL_TEXT[row.valuationNullReason ?? ''] ?? row.valuationNullReason ?? '原因未記錄'}</Gap></p>
              {list(row.flags).length ? <p className="flex flex-wrap gap-1">{row.flags.map((flag) => <Badge key={flag} tone="warn">{flag}</Badge>)}</p> : null}
              <Mentions mentions={row.mentions} />
            </li>
          ))}
        </ul>
      ) : <Empty>無。</Empty>}
    </Card>
  );
}

// ───────────────────────── 來源動態 ─────────────────────────

export function SourcesTab({ report }: { report: DeskReport }) {
  const feed = mentionFeed(report);
  const bySource = mentionsBySource(feed);
  return (
    <div className="space-y-4">
      <Card aria-labelledby="desk-source-health">
        <h2 id="desk-source-health" className="text-lg font-semibold">來源健康</h2>
        <div className="mt-3">
          <TableWrap label="來源健康">
            <thead><tr><th>來源</th><th>狀態</th><th>檢查時間</th><th>說明</th></tr></thead>
            <tbody>
              {list(report.sourceHealth).map((line, i) => (
                <tr key={`${line.source}-${i}`}>
                  <td>{line.source}</td>
                  <td>{!line.ok ? <Badge tone="bad">失敗</Badge> : line.stale ? <Badge tone="warn">過期（{line.ageDays} 天）</Badge> : <Badge tone="good">正常</Badge>}</td>
                  <td><Value value={line.checkedAt || null} gap="從未檢查" /></td>
                  <td>{line.detail}</td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </div>
      </Card>
      <Card aria-labelledby="desk-source-summary">
        <h2 id="desk-source-summary" className="text-lg font-semibold">各來源提及（本日報表內）</h2>
        {bySource.length ? (
          <div className="mt-3">
            <TableWrap label="各來源提及">
              <thead><tr><th>來源</th><th>提及則數</th><th>股票數</th><th>最近</th></tr></thead>
              <tbody>
                {bySource.map((row) => (
                  <tr key={row.source}><td>{row.source}</td><td>{row.count}</td><td>{row.symbols}</td><td><Value value={row.latest} gap="無日期" /></td></tr>
                ))}
              </tbody>
            </TableWrap>
          </div>
        ) : <Gap>本日報表內沒有任何來源提及</Gap>}
      </Card>
      <Card aria-labelledby="desk-source-feed">
        <h2 id="desk-source-feed" className="text-lg font-semibold">提及動態</h2>
        {feed.length ? (
          <ul className="mt-3 divide-y divide-[var(--line)] text-sm">
            {feed.map((row, i) => (
              <li key={`${row.symbol}-${row.source}-${row.publishedAt}-${i}`} className="flex flex-wrap gap-x-3 py-1.5">
                <Value value={dateOf(row.publishedAt)} gap="發布日期未記錄" />
                <span className="font-medium">{row.source}</span>
                <span>{row.symbol} {row.name ?? ''}</span>
                <Badge>{row.list}</Badge>
                {row.url ? <ExternalLink href={row.url}>原文</ExternalLink> : null}
              </li>
            ))}
          </ul>
        ) : <Empty>無。</Empty>}
      </Card>
    </div>
  );
}

// ───────────────────────── 辯論與用量 ─────────────────────────

function tokens(value: number | null) {
  return value === null ? <Gap>CLI 未回報</Gap> : value.toLocaleString('en-US');
}

export function DebateTab({ report, debates, debateErrors, latest }: { report: DeskReport; debates: readonly DebateRunRecord[]; debateErrors: readonly string[]; latest: ReadonlyMap<string, LatestDebate> }) {
  const totals = sumUsage(debates.flatMap((run) => list(run.usage)));
  return (
    <div className="space-y-4">
      <Card aria-labelledby="desk-debate-top10">
        <h2 id="desk-debate-top10" className="text-lg font-semibold">本日 Top 10 的辯論狀態</h2>
        <p className="mt-1 text-sm text-stone-600 dark:text-stone-300">辯論只在手動觸發時執行（每次最多 12 檔），可否決或降級，不能加入名單外股票；頁面不會自動重跑。</p>
        {list(report.top10).length ? (
          <div className="mt-3">
            <TableWrap label="辯論狀態">
              <thead><tr><th>股票</th><th>結論</th><th>辯論日期</th><th>輸入</th></tr></thead>
              <tbody>
                {report.top10.map((entry) => {
                  const status = debateStatus(entry, latest);
                  return (
                    <tr key={entry.symbol} data-testid={`debate-${entry.symbol}`}>
                      <td>{entry.symbol} {entry.name}</td>
                      {status.state === 'none' ? (
                        <td colSpan={3}><Gap>尚未辯論</Gap></td>
                      ) : (
                        <>
                          <td>{VERDICT_TEXT[status.result.verdict] ?? status.result.verdict}</td>
                          <td className="whitespace-nowrap">{dateOf(status.runAt) ?? status.runAt}</td>
                          <td>{status.state === 'inputs_changed' ? <Badge tone="warn">輸入已在上次辯論後變更</Badge> : <Badge tone="good">與辯論時相同</Badge>}</td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </TableWrap>
          </div>
        ) : <Empty>今日沒有 Top 10。</Empty>}
      </Card>

      <Card aria-labelledby="desk-debate-usage">
        <h2 id="desk-debate-usage" className="text-lg font-semibold">用量（全部辯論紀錄）</h2>
        {debateErrors.length ? <ul className="mt-2 space-y-1">{debateErrors.map((error) => <li key={error}><Gap>{error}</Gap></li>)}</ul> : null}
        {totals.length ? (
          <div className="mt-3">
            <TableWrap label="各模型用量">
              <thead><tr><th>CLI</th><th>模型</th><th>請求</th><th>輸入 token</th><th>輸出 token</th></tr></thead>
              <tbody>
                {totals.map((row) => (
                  <tr key={`${row.cli}-${row.model}`}><td>{row.cli}</td><td>{row.model}</td><td>{row.requests}</td><td>{tokens(row.inputTokens)}</td><td>{tokens(row.outputTokens)}</td></tr>
                ))}
              </tbody>
            </TableWrap>
          </div>
        ) : <p className="mt-2"><Gap>尚無辯論紀錄：辯論需手動觸發（`npm run desk -- debate`）</Gap></p>}
      </Card>

      {debates.map((run) => (
        <Card key={run.runAt} aria-label={`辯論 ${run.runAt}`}>
          <H2>辯論 {run.runAt}</H2>
          <p className="mt-1 text-sm">請求 {run.requestsUsed} / 上限 {run.requestCap}；辯論 {list(run.stocks).length} 檔</p>
          <ul className="mt-2 space-y-1 text-sm">
            {list(run.stocks).map((stock) => (
              <li key={stock.symbol}>
                {stock.symbol} {stock.name ?? ''}：{VERDICT_TEXT[stock.verdict] ?? stock.verdict}（讀 {stock.reportDate} 日報；{sumUsage(list(stock.usage)).map((u) => `${u.model} ${u.requests} 次`).join('、') || '用量未記錄'}）
              </li>
            ))}
          </ul>
          {list(run.notDebated).length ? (
            <p className="mt-2 text-sm">未辯論：{run.notDebated.map((item) => `${item.symbol}（${item.reason}）`).join('、')}</p>
          ) : null}
        </Card>
      ))}
    </div>
  );
}
