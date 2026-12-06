import { fmtScore } from '../../shared/format.ts';
import type { FinalsTeamRow } from '../../shared/finals.ts';
import { unstar, useStars } from '../lib/stars.ts';

/** 决赛页关注条：展示综合名次/总分、学习分、黑客松分及两项子榜名次。 */
export function FinalsStarBar({
  teams,
  onOpen,
}: {
  teams: FinalsTeamRow[];
  onOpen: (key: string) => void;
}) {
  const { stars } = useStars();
  const watched = stars
    .map((s) => teams.find((t) => t.key === s.key))
    .filter((t): t is FinalsTeamRow => Boolean(t));

  if (!watched.length) return null;

  return (
    <section className="card px-4 py-3" aria-label="我关注的队伍">
      <div className="mb-2 flex items-center gap-2">
        <h2 className="card-title">★ 我关注的队伍</h2>
        <span className="text-xs text-slate-400">保存在本机浏览器</span>
      </div>
      <div className="flex gap-2 overflow-x-auto pb-0.5">
        {watched.map((t) => (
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
          </div>
        ))}
      </div>
    </section>
  );
}
