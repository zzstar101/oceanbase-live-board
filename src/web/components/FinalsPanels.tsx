import { useMemo, useState } from 'react';
import { fmtHM, fmtScore, timeAgo } from '../../shared/format.ts';
import { FINALS_CUTOFF_RANK, type FinalsChange, type FinalsTeamRow } from '../../shared/finals.ts';
import type { FinalsPredictionModel } from '../../shared/finals-predict.ts';
import { filterByProvince, provinceShort } from '../../shared/province.ts';
import { useNow } from '../lib/hooks.ts';
import { useStars } from '../lib/stars.ts';
import { cx, Empty, Pill, RankBadge, ScoreDelta } from './ui.tsx';

function avgOf(xs: number[]): number | null {
  return xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null;
}

function medianOf(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

/** 决赛「分数构成」面板：档位线、各分项均分/极值、以及初赛直通 vs 加赛晋级对比。 */
export function FinalsBreakdownPanel({
  teams,
  prediction,
  onOpen,
}: {
  teams: FinalsTeamRow[];
  prediction?: FinalsPredictionModel | null;
  onOpen: (key: string) => void;
}) {
  const ordered = useMemo(
    () => teams.slice().sort((a, b) => a.rank - b.rank || b.totalScore - a.totalScore),
    [teams],
  );
  const tierLines = useMemo(
    () =>
      [1, 3, 10, 20, 30, 50].map((n) => {
        const hit = n <= ordered.length ? ordered[n - 1]! : null;
        return { n, row: hit };
      }),
    [ordered],
  );

  const totals = ordered.map((t) => t.totalScore);
  const learnings = ordered.map((t) => t.learningScore);
  const learningScored = ordered.filter((t) => t.learningRank != null).map((t) => t.learningScore);
  const hackathons = ordered.map((t) => t.hackathonScore);
  const perfCount = ordered.filter((t) => t.performanceRaw != null).length;
  const promptCount = ordered.filter((t) => t.promptRaw != null).length;

  const prelimCohort = ordered.filter((t) => t.qualPath === 'preliminary');
  const playoffCohort = ordered.filter((t) => t.qualPath === 'playoff');
  const hasCohorts = prelimCohort.length > 0 || playoffCohort.length > 0;

  if (!ordered.length) return <Empty>暂无决赛成绩数据</Empty>;

  const cohortStats = (label: string, tone: 'brand' | 'amber', list: FinalsTeamRow[]) => ({
    label,
    tone,
    count: list.length,
    bestRank: list[0]?.rank ?? null,
    top20: list.filter((t) => t.rank <= FINALS_CUTOFF_RANK).length,
    avgTotal: avgOf(list.map((t) => t.totalScore)),
    avgLearning: avgOf(list.map((t) => t.learningScore)),
    avgHackathon: avgOf(list.map((t) => t.hackathonScore)),
  });

  const cutoff20 = ordered.length >= FINALS_CUTOFF_RANK ? ordered[FINALS_CUTOFF_RANK - 1]! : null;
  const near20 = cutoff20
    ? ordered.slice(Math.max(0, FINALS_CUTOFF_RANK - 8), Math.min(ordered.length, FINALS_CUTOFF_RANK + 8))
    : [];

  const cohorts = hasCohorts
    ? [
        cohortStats('初赛直通 50 强', 'brand', prelimCohort),
        cohortStats('加赛晋级 50 强', 'amber', playoffCohort),
      ]
    : [];

  return (
    <div className="space-y-6">
      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h3 className="card-title">120 分构成概览</h3>
          <Pill tone="brand">学习 40 + 性能 40 + Prompt 40</Pill>
        </div>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
            <div className="text-xs text-slate-500 dark:text-slate-400">综合均值 / 中位</div>
            <div className="num mt-0.5 text-lg font-semibold">
              {fmtScore(avgOf(totals), 2)} <span className="text-xs font-normal text-slate-400">/ {fmtScore(medianOf(totals), 2)}</span>
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
            <div className="text-xs text-slate-500 dark:text-slate-400">学习均值(已出分) / 最高</div>
            <div className="num mt-0.5 text-lg font-semibold">
              {learningScored.length ? fmtScore(avgOf(learningScored), 2) : '0.00'}{' '}
              <span className="text-xs font-normal text-slate-400">/ {fmtScore(Math.max(...learnings), 2)}</span>
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
            <div className="text-xs text-slate-500 dark:text-slate-400">黑客松均值 / 最高</div>
            <div className="num mt-0.5 text-lg font-semibold">
              {fmtScore(avgOf(hackathons), 2)} <span className="text-xs font-normal text-slate-400">/ {fmtScore(Math.max(...hackathons), 2)}</span>
            </div>
          </div>
          <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-slate-800/50">
            <div className="text-xs text-slate-500 dark:text-slate-400">各分项已出分队伍</div>
            <div className="num mt-0.5 text-lg font-semibold">
              {learningScored.length}{' '}
              <span className="text-xs font-normal text-slate-400">学习 · {perfCount} 性能 · {promptCount} Prompt</span>
            </div>
          </div>
        </div>
      </div>

      <div>
        <h3 className="card-title mb-2">综合榜档位分数线</h3>
        <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-700">
                <th className="px-3 py-2 font-medium">档位</th>
                <th className="px-3 py-2 font-medium">压线队伍</th>
                <th className="px-3 py-2 text-right font-medium">综合分</th>
                <th className="px-3 py-2 text-right font-medium">学习分</th>
                <th className="px-3 py-2 text-right font-medium">黑客松分</th>
              </tr>
            </thead>
            <tbody>
              {tierLines.map(({ n, row }) => (
                <tr
                  key={n}
                  onClick={() => row && onOpen(row.key)}
                  className={cx(
                    'border-b border-slate-100 last:border-0 dark:border-slate-800',
                    row && 'cursor-pointer hover:bg-brand-50/60 dark:hover:bg-brand-500/10',
                  )}
                >
                  <td className="px-3 py-2 font-medium">
                    {n === 1 ? '第 1 名' : `前 ${n} 名`}
                    {n === FINALS_CUTOFF_RANK && (
                      <span className="badge ml-1.5 bg-amber-50 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">奖项线</span>
                    )}
                  </td>
                  <td className="max-w-[12rem] truncate px-3 py-2">
                    {row ? (
                      <span className="inline-flex items-center gap-2">
                        <RankBadge rank={row.rank} />
                        <span className="truncate">{row.name}</span>
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="num px-3 py-2 text-right font-semibold">{row ? fmtScore(row.totalScore, 2) : '—'}</td>
                  <td className="num px-3 py-2 text-right text-slate-600 dark:text-slate-300">{row ? fmtScore(row.learningScore, 2) : '—'}</td>
                  <td className="num px-3 py-2 text-right text-slate-600 dark:text-slate-300">{row ? fmtScore(row.hackathonScore, 2) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {cutoff20 && (
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <h3 className="card-title">前 {FINALS_CUTOFF_RANK} 名线附近队伍</h3>
            <Pill tone="amber">线 {fmtScore(cutoff20.totalScore, 2)} 分</Pill>
            {prediction?.status === 'ready' && prediction.cutoffMedian != null && (
              <Pill tone="brand">
                预测终榜线 {fmtScore(prediction.cutoffMedian, 1)}（{fmtScore(prediction.cutoffP10, 1)}~{fmtScore(prediction.cutoffP90, 1)}）
              </Pill>
            )}
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
            <table className="w-full min-w-[540px] text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-700">
                  <th className="px-3 py-2 font-medium">名次</th>
                  <th className="px-3 py-2 font-medium">队伍</th>
                  <th className="px-3 py-2 text-right font-medium">综合分</th>
                  <th className="px-3 py-2 text-right font-medium">距第 {FINALS_CUTOFF_RANK} 名线</th>
                  <th className="px-3 py-2 text-right font-medium">状态</th>
                </tr>
              </thead>
              <tbody>
                {near20.map((t) => {
                  const gap = t.totalScore - cutoff20.totalScore;
                  const qualified = t.rank <= FINALS_CUTOFF_RANK || gap >= -1e-9;
                  return (
                    <tr
                      key={t.key}
                      onClick={() => onOpen(t.key)}
                      className="cursor-pointer border-b border-slate-100 last:border-0 hover:bg-brand-50/60 dark:border-slate-800 dark:hover:bg-brand-500/10"
                    >
                      <td className="num px-3 py-2 font-medium">
                        <RankBadge rank={t.rank} />
                      </td>
                      <td className="max-w-[12rem] truncate px-3 py-2 font-medium">{t.name}</td>
                      <td className="num px-3 py-2 text-right font-semibold">{fmtScore(t.totalScore, 2)}</td>
                      <td className="num px-3 py-2 text-right text-slate-500">
                        {gap >= 0 ? `+${fmtScore(gap, 2)}` : fmtScore(gap, 2)}
                      </td>
                      <td className="px-3 py-2 text-right">
                        {qualified ? (
                          <span className="badge bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">前 {FINALS_CUTOFF_RANK} 区</span>
                        ) : (
                          <span className="text-xs text-slate-400">追赶中</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {cohorts.length > 0 && (
        <div>
          <h3 className="card-title mb-2">晋级路径表现对比（按初赛/加赛队伍 ID 关联）</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            {cohorts.map((c) => (
              <div key={c.label} className="rounded-lg border border-slate-200 p-3.5 dark:border-slate-700">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-sm font-semibold">{c.label}</span>
                  <Pill tone={c.tone}>{c.count} 队</Pill>
                </div>
                <dl className="grid grid-cols-2 gap-y-2 text-xs">
                  <div>
                    <dt className="text-slate-500">综合均值</dt>
                    <dd className="num mt-0.5 text-sm font-semibold">{fmtScore(c.avgTotal, 2)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">最高名次 / 前{FINALS_CUTOFF_RANK}</dt>
                    <dd className="num mt-0.5 text-sm font-semibold">
                      {c.bestRank == null ? '—' : `#${c.bestRank}`} · {c.top20} 队
                    </dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">学习均值</dt>
                    <dd className="num mt-0.5 text-sm font-medium">{fmtScore(c.avgLearning, 2)}</dd>
                  </div>
                  <div>
                    <dt className="text-slate-500">黑客松均值</dt>
                    <dd className="num mt-0.5 text-sm font-medium">{fmtScore(c.avgHackathon, 2)}</dd>
                  </div>
                </dl>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** 决赛实时动态：官方接口不含提交/出分时间戳，仅记录页面打开期间轮询比对到的变动。 */
export function FinalsFeedPanel({
  changes,
  province,
  onOpen,
}: {
  changes: FinalsChange[];
  province: string;
  onOpen: (key: string) => void;
}) {
  const now = useNow(30_000);
  const { stars } = useStars();
  const [scope, setScope] = useState<'all' | 'star'>('all');

  const items = useMemo(() => {
    const starKeys = new Set(stars.map((s) => s.key));
    let list = province ? filterByProvince(changes, province) : changes;
    if (scope === 'star') list = list.filter((c) => starKeys.has(c.key));
    return list.slice(0, 60).map((c) => ({ ...c, starred: starKeys.has(c.key) }));
  }, [changes, province, scope, stars]);

  return (
    <section className="card p-4">
      <header className="mb-2 flex items-center justify-between gap-2">
        <h2 className="card-title flex items-center gap-1.5">
          <span className="pulse-dot size-2 rounded-full bg-emerald-500" />
          决赛动态
        </h2>
        <div className="flex gap-1">
          {(
            [
              ['all', '全部'],
              ['star', '★ 关注'],
            ] as const
          ).map(([k, l]) => (
            <button key={k} type="button" className="chip px-2 py-0.5 text-[11px]" aria-pressed={scope === k} onClick={() => setScope(k)}>
              {l}
            </button>
          ))}
        </div>
      </header>

      {items.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-400">
          {changes.length === 0 ? '页面打开后若检测到分数或名次变化，会实时显示在这里' : '当前筛选范围内暂无变化'}
        </p>
      ) : (
        <ol className="max-h-[540px] space-y-0.5 overflow-y-auto pr-1">
          {items.map((x, idx) => (
            <li key={`${x.key}|${x.at}|${idx}`}>
              <button
                type="button"
                onClick={() => onOpen(x.key)}
                className={cx(
                  'flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/60',
                  x.starred && 'bg-amber-50/70 dark:bg-amber-400/10',
                )}
              >
                <span className="num mt-0.5 w-10 shrink-0 text-[11px] text-slate-400" title={timeAgo(x.at, now)}>
                  {fmtHM(x.at)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1">
                    {x.starred && <span className="text-amber-500">★</span>}
                    <span className="truncate text-[13px] font-medium">{x.name}</span>
                    {x.province && <span className="shrink-0 text-[11px] text-slate-400">{provinceShort(x.province)}</span>}
                  </span>
                  <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">
                    第 {x.rank} 名
                    {x.prevRank != null && x.prevRank !== x.rank && (
                      <span className={x.prevRank > x.rank ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-500'}>
                        （{x.prevRank > x.rank ? '↑' : '↓'} 自 {x.prevRank}）
                      </span>
                    )}
                    {x.prevLearningScore != null && Math.abs(x.learningScore - x.prevLearningScore) > 1e-9 && (
                      <span className="text-emerald-600 dark:text-emerald-400"> · 学习 {fmtScore(x.learningScore, 2)}</span>
                    )}
                    {x.kind === 'new' && <span className="text-brand-600"> · 首次上榜</span>}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col items-end gap-0.5">
                  <span className="num text-[13px] font-semibold">{fmtScore(x.totalScore, 2)}</span>
                  {x.prevTotalScore != null && <ScoreDelta d={x.totalScore - x.prevTotalScore} />}
                </span>
              </button>
            </li>
          ))}
        </ol>
      )}
      <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
        决赛公开榜无提交与出分时间戳；此处动态为页面保持打开期间每次自动刷新比对出的分数与名次变动。
      </p>
    </section>
  );
}
