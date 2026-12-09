/** Small presentational pieces shared by the desk tabs (server components). */
import type { ReactNode } from 'react';
import { isHttpUrl } from '@/lib/desk/page/view';

/** A named gap: shown instead of a value, never filled with a number. */
export function Gap({ children }: { children: ReactNode }) {
  return (
    <span data-gap className="inline-flex items-baseline gap-1 rounded-md border border-amber-600/40 bg-amber-100 px-1.5 py-0.5 text-sm text-amber-950 dark:border-amber-300/40 dark:bg-amber-950/60 dark:text-amber-100">
      <span aria-hidden="true">⚠</span>
      <span>缺：{children}</span>
    </span>
  );
}

export function Card({ children, className = '', ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return (
    <section {...rest} className={`rounded-2xl border border-[var(--line)] bg-[var(--surface)] p-4 sm:p-5 ${className}`}>
      {children}
    </section>
  );
}

export function H2({ children }: { children: ReactNode }) {
  return <h2 className="text-lg font-semibold tracking-tight">{children}</h2>;
}

export function H3({ children }: { children: ReactNode }) {
  return <h3 className="text-sm font-semibold uppercase tracking-wide text-stone-600 dark:text-stone-300">{children}</h3>;
}

export function Badge({ children, tone = 'neutral' }: { children: ReactNode; tone?: 'neutral' | 'good' | 'warn' | 'bad' }) {
  const tones = {
    neutral: 'border-stone-400/50 bg-stone-100 text-stone-800 dark:bg-stone-800 dark:text-stone-100',
    good: 'border-emerald-600/40 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-100',
    warn: 'border-amber-600/40 bg-amber-50 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100',
    bad: 'border-rose-600/40 bg-rose-50 text-rose-900 dark:bg-rose-950/60 dark:text-rose-100',
  };
  return <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>;
}

/** Cells wrap on narrow screens; the wrapper still scrolls if a long token cannot wrap. */
export function TableWrap({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="-mx-1 overflow-x-auto px-1" role="region" aria-label={label} tabIndex={0}>
      <table className="w-full border-collapse text-sm [&_td]:break-words [&_td]:border-t [&_td]:border-[var(--line)] [&_td]:px-2 [&_td]:py-1.5 [&_td]:align-top [&_th]:px-2 [&_th]:py-1.5 [&_th]:text-left [&_th]:font-medium [&_th]:text-stone-600 dark:[&_th]:text-stone-300">
        {children}
      </table>
    </div>
  );
}

/** A value, or the gap that replaces it. */
export function Value({ value, gap }: { value: ReactNode | null | undefined; gap: ReactNode }) {
  return value === null || value === undefined || value === '' ? <Gap>{gap}</Gap> : <>{value}</>;
}

export function ExternalLink({ href, children }: { href: string | null | undefined; children: ReactNode }) {
  if (!isHttpUrl(href)) return <>{children}</>;
  return (
    <a href={href} target="_blank" rel="noreferrer noopener" className="text-sky-700 underline underline-offset-2 dark:text-sky-300">
      {children}
    </a>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-stone-600 dark:text-stone-300">{children}</p>;
}
