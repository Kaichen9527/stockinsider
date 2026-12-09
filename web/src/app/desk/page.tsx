/**
 * `/desk`: the owner's private research desk (spec: desk-private-report).
 * Served only when DESK_PAGE_ENABLED=1 and the request host is loopback; the
 * proxy answers 404 first, and this page checks again before reading any file.
 * Read-only: it shows the stored daily report and debate records, never runs
 * a step, never calls an AI CLI.
 */
import type { Metadata } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { notFound } from 'next/navigation';
import { latestDebateBySymbol } from '@/lib/desk/debate/record';
import { deskPageAccess } from '@/lib/desk/page/access';
import { loadDeskPage } from '@/lib/desk/page/load';
import { DESK_TABS, parseTab, type DeskTabId } from '@/lib/desk/page/view';
import { CheapValueTab, DebateTab, MarketTab, MomentumTab, SourcesTab, Top10Tab, WatchlistTab } from './tabs';
import { Card, Gap } from './ui';

export const dynamic = 'force-dynamic';
export const revalidate = 0;
export const fetchCache = 'force-no-store';

export const metadata: Metadata = {
  title: '研究台（本機）',
  robots: { index: false, follow: false },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value) ?? null;

function href(tab: DeskTabId, date: string | null) {
  const params = new URLSearchParams({ tab });
  if (date) params.set('date', date);
  return `/desk?${params.toString()}`;
}

export default async function DeskPage({ searchParams }: { searchParams: SearchParams }) {
  const access = deskPageAccess({ enabled: process.env.DESK_PAGE_ENABLED, headers: await headers() });
  if (!access.allowed) notFound();

  const params = await searchParams;
  const tab = parseTab(params.tab);
  const requestedDate = first(params.date);
  const data = loadDeskPage({ date: requestedDate });
  const report = data.report;
  const latest = latestDebateBySymbol(data.debates);
  const dateParam = requestedDate ? data.date ?? requestedDate : null;
  const tabCounts: Partial<Record<DeskTabId, number>> = report
    ? { top10: report.top10?.length ?? 0, cheap: report.cheapValue?.length ?? 0, watch: report.watchlist?.length ?? 0, momentum: report.momentumOnly?.length ?? 0 }
    : {};

  return (
    <main className="mx-auto max-w-6xl space-y-4 px-3 pb-16 pt-2 sm:px-5">
      <header className="space-y-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h1 className="text-2xl font-semibold tracking-tight">研究台</h1>
          <span className="rounded-full border border-[var(--line)] px-2 py-0.5 text-xs">僅本機</span>
          {data.date ? <span className="text-sm">日報 {data.date}</span> : null}
          {report ? <span className="text-xs text-stone-600 dark:text-stone-300">政策 {report.policyVersion}｜產生 {report.generatedAt}</span> : null}
        </div>
        <p className="text-sm text-stone-600 dark:text-stone-300">依規則推導的研究訊號，不是個人化投資建議；分數不是機率。本頁只讀本機資料，不上傳、不提交。</p>
        {data.dates.length > 1 ? (
          <nav aria-label="日報日期" className="flex flex-wrap items-center gap-1 text-sm">
            <span className="text-stone-600 dark:text-stone-300">其他日期：</span>
            {data.dates.slice(0, 10).map((date) => (
              <Link
                key={date}
                href={href(tab, date === data.dates[0] ? null : date)}
                prefetch={false}
                aria-current={date === data.date ? 'date' : undefined}
                className="inline-flex min-h-9 items-center rounded-md px-2 underline-offset-2 hover:underline aria-[current=date]:bg-stone-800 aria-[current=date]:text-white dark:aria-[current=date]:bg-stone-200 dark:aria-[current=date]:text-stone-900"
              >
                {date}
              </Link>
            ))}
          </nav>
        ) : null}
      </header>

      <nav aria-label="研究台分頁">
        <ul className="flex flex-wrap gap-1 border-b border-[var(--line)] pb-2">
          {DESK_TABS.map((item) => (
            <li key={item.id}>
              <Link
                href={href(item.id, dateParam)}
                prefetch={false}
                aria-current={item.id === tab ? 'page' : undefined}
                className="inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-medium hover:bg-[var(--surface-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-700 aria-[current=page]:bg-[var(--cta-background)] aria-[current=page]:text-[var(--cta-foreground)]"
              >
                {item.label}
                {tabCounts[item.id] !== undefined ? <span className="ml-1 text-xs opacity-80">{tabCounts[item.id]}</span> : null}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div role="region" aria-label={DESK_TABS.find((item) => item.id === tab)?.label} data-tab={tab}>
        {data.dataDirError ? (
          <Card><Gap>資料目錄無法使用：{data.dataDirError}</Gap></Card>
        ) : !report ? (
          <Card><Gap>{data.reportError ?? '尚無日報'}</Gap></Card>
        ) : tab === 'market' ? (
          <MarketTab report={report} />
        ) : tab === 'top10' ? (
          <Top10Tab report={report} latest={latest} />
        ) : tab === 'cheap' ? (
          <CheapValueTab report={report} />
        ) : tab === 'watch' ? (
          <WatchlistTab report={report} />
        ) : tab === 'momentum' ? (
          <MomentumTab report={report} />
        ) : tab === 'sources' ? (
          <SourcesTab report={report} />
        ) : (
          <DebateTab report={report} debates={data.debates} debateErrors={data.debateErrors} latest={latest} />
        )}
      </div>
    </main>
  );
}
