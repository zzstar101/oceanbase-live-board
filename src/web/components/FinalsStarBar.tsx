import { useMemo } from 'react';
import { fmtScore } from '../../shared/format.ts';
import type { FinalsTeamRow } from '../../shared/finals.ts';
import {
  fmtProb,
  predictFinalsTeam,
  type FinalsPredictionModel,
  type FinalsTeamPrediction,
} from '../../shared/finals-predict.ts';
import { unstar, useStars } from '../lib/stars.ts';
import { cx } from './ui.tsx';

function probBadgeClass(pred: FinalsTeamPrediction): string {
  if (pred.status === 'finalized') {
    return pred.probTopK >= 1
      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
      : 'bg-slate-200/70 text-slate-600 dark:bg-slate-700/60 dark:text-slate-300';
  }
  if (pred.probTopK >= 0.75) return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300';
  if (pred.probTopK >= 0.35) return 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300';
  if (pred.probTopK > 0) return 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300';
  return 'bg-slate-200/70 text-slate-600 dark:bg-slate-700/60 dark:text-slate-300';
}

/** 决赛页关注条：展示综合名次/总分、学习分、黑客松分、两项子榜名次及前 20 实时概率预测。 */
export function FinalsStarBar({
  teams,
  prediction,
  onOpen,
}: {
  teams: FinalsTeamRow[];
  prediction?: FinalsPredictionModel | null;
  onOpen: (key: string) => void;
}) {
  const { stars } = useStars();
  const watched = useMemo(
    () => stars.map((s) => teams.find((t) => t.key === s.key)).filter((t): t is FinalsTeamRow => Boolean(t)),
    [stars, teams],
  );
  const predMap = useMemo(() => {
    const m = new Map<string, FinalsTeamPrediction>();
    if (!prediction || prediction.status === 'insufficient') return m;
    for (const t of watched) {
      const p = predictFinalsTeam(prediction, t);
      if (p) m.set(t.key, p);
    }
    return m;
  }, [prediction, watched]);

  if (!watched.length) return null;

  return (
    <section className="card px-4 py-3" aria-label="我关注的队伍">
      <div className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1">
        <h2 className="card-title">★ 我关注的队伍</h2>
        <span className="text-xs text-slate-400">保存在本机浏览器</span>
        {prediction?.status === 'ready' && prediction.cutoffMedian != null && (
          <span className="num text-xs text-slate-500 dark:text-slate-400">
            · 预测前 {prediction.cutoffRank} 线 {fmtScore(prediction.cutoffMedian, 1)}（80% 区间 {fmtScore(prediction.cutoffP10, 1)}~{fmtScore(prediction.cutoffP90, 1)} · 已出 {prediction.gradedCount}/{prediction.totalTeams} 队学习分）
          </span>
        )}
      </div>
      <div className="flex gap-2 overflow-x-auto pb-0.5">
        {watched.map((t) => {
          const pred = predMap.get(t.key);
          return (
            <div
              key={t.key}
              className="group relative w-[20rem] shrink-0 cursor-pointer rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2.5 hover:border-amber-300 dark:border-amber-400/30 dark:bg-amber-400/5"
              onClick={() => onOpen(t.key)}
            >
              <button
                type="button"
                className="absolute top-1.5 right-2 text-xs text-slate-400 opacity-0 group-hover:opacity-100 hover:text-rose-500"
                onClick={(e) => {
                  e.stopPropagation();
                  unstar(t.key);
                }}
                title="取消关注"
              >
                ✕
              </button>
              <div className="truncate pr-4 text-sm font-semibold">{t.name}</div>
              <div className="truncate text-xs text-slate-500">{[t.school, t.province].filter(Boolean).join(' · ') || '—'}</div>
              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                <span>
                  <span className="text-slate-500">综合 </span>
                  <b className="num">#{t.rank}</b>
                  <span className="num ml-1">{fmtScore(t.totalScore, 2)}</span>
                </span>
                <span>
                  <span className="text-slate-500">学习 </span>
                  {t.learningRank != null && <b className="num mr-1">#{t.learningRank}</b>}
                  <b className="num">{fmtScore(t.learningScore, 2)}</b>
                </span>
                <span>
                  <span className="text-slate-500">黑客松 </span>
                  <b className="num">{fmtScore(t.hackathonScore, 2)}</b>
                </span>
                {t.performanceRank != null && (
                  <span>
                    <span className="text-slate-500">性能 </span>
                    <b className="num">#{t.performanceRank}</b>
                  </span>
                )}
                {t.promptRank != null && (
                  <span>
                    <span className="text-slate-500">Prompt </span>
                    <b className="num">#{t.promptRank}</b>
                  </span>
                )}
              </div>
              {pred && (
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-amber-200/60 pt-1.5 text-[11px] dark:border-amber-400/20">
                  <span className={cx('badge num font-medium', probBadgeClass(pred))}>
                    {pred.status === 'finalized'
                      ? pred.probTopK >= 1
                        ? `前 ${pred.cutoffRank} 已定`
                        : `未进前 ${pred.cutoffRank}`
                      : `前 ${pred.cutoffRank} 概率 ${fmtProb(pred.probTopK)}`}
                  </span>
                  <span className="num text-slate-600 dark:text-slate-300">预计 #{pred.expectedRank.toFixed(1)}</span>
                  {pred.isGraded && pred.status === 'ready' && pred.probTopK > 0.001 && pred.probTopK < 0.999 && (
                    <span className="num text-slate-500 dark:text-slate-400">稳前{pred.cutoffRank} {fmtProb(pred.probStrictTopK)}</span>
                  )}
                  {!pred.isGraded && pred.status === 'ready' && (
                    <span className="num text-slate-500 dark:text-slate-400">
                      {pred.needRawFor50 != null
                        ? pred.needRawFor50 === 0
                          ? '学习出分即稳'
                          : `需原始≥${pred.needRawFor50}`
                        : '学习未出'}
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
