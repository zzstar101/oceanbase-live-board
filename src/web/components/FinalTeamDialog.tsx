import type { ReactNode } from 'react';
import {
  finalsLearningRawEstimate,
  finalsTeamToRow,
  type FinalsTeamRow,
} from '../../shared/finals.ts';
import { fmtScore } from '../../shared/format.ts';
import { toggleStar, useStars } from '../lib/stars.ts';
import { Pill, RankBadge, StarButton } from './ui.tsx';

function Box({ label, value, sub }: { label: string; value: ReactNode; sub?: ReactNode }) {
  return (
    <div className="rounded-lg border border-slate-200 px-3 py-2.5 dark:border-slate-700">
      <div className="text-xs text-slate-500 dark:text-slate-400">{label}</div>
      <div className="num mt-1 text-lg font-semibold">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-slate-400">{sub}</div>}
    </div>
  );
}

const QUAL_PILL: Record<FinalsTeamRow['qualPath'], { label: string; tone: 'brand' | 'amber' } | null> = {
  preliminary: { label: '初赛直通 50 强', tone: 'brand' },
  playoff: { label: '加赛晋级 50 强', tone: 'amber' },
  unknown: null,
};

/** 决赛队伍详情弹窗：120 分构成、性能/Prompt 原始分与子榜名次、初赛/加赛晋级履历。 */
export function FinalTeamDialog({ team, onClose }: { team: FinalsTeamRow | null; onClose: () => void }) {
  const { isStarred } = useStars();
  const starRow = team ? finalsTeamToRow(team, 'total') : null;

  const open = (d: HTMLDialogElement | null) => {
    if (d && !d.open) {
      d.showModal();
      d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    }
  };

  const qual = team ? QUAL_PILL[team.qualPath] : null;

  return (
    <dialog
      ref={open}
      closedby="any"
      onClose={onClose}
      onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}
      className="m-auto w-[min(760px,calc(100vw-1.5rem))] max-h-[min(90dvh,820px)] rounded-xl border border-slate-200 bg-white p-0 text-slate-800 shadow-2xl backdrop:bg-slate-900/40 backdrop:backdrop-blur-[2px] dark:border-slate-700 dark:bg-[#0f141d] dark:text-slate-100"
      aria-label={team ? `${team.name} 详情` : '队伍详情'}
    >
      {!team ? (
        <div className="p-8 text-center text-slate-500">
          在当前决赛榜单里找不到这支队伍
          <div className="mt-4">
            <form method="dialog">
              <button className="btn">关闭</button>
            </form>
          </div>
        </div>
      ) : (
        <div className="flex max-h-[inherit] flex-col">
          <header className="flex items-start gap-3 border-b border-slate-200 px-5 py-4 dark:border-slate-800">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="truncate text-lg font-semibold">{team.name}</h2>
                <StarButton
                  on={starRow ? isStarred(starRow) : false}
                  onClick={() => starRow && toggleStar(starRow)}
                  label={team.name}
                />
                {qual && <Pill tone={qual.tone}>{qual.label}</Pill>}
              </div>
              <div className="mt-0.5 text-sm text-slate-500 dark:text-slate-400">
                {[team.school, team.province, team.advisor && `导师 ${team.advisor}`].filter(Boolean).join(' · ') || '—'}
              </div>
            </div>
            <form method="dialog" className="contents">
              <button data-autofocus className="btn px-2" aria-label="关闭">
                ✕
              </button>
            </form>
          </header>

          <div className="space-y-4 overflow-y-auto px-5 py-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Box label="综合名次" value={<RankBadge rank={team.rank} />} />
              <Box label="综合分" value={fmtScore(team.totalScore, 2)} sub="学习 + 黑客松（满分 120）" />
              <Box
                label="学习得分"
                value={fmtScore(team.learningScore, 2)}
                sub={
                  team.learningRank != null
                    ? `第 ${team.learningRank} 名 · 约合原始 ${finalsLearningRawEstimate(team.learningScore)}/100`
                    : '满分 40 · 暂未出分'
                }
              />
              <Box label="黑客松得分" value={fmtScore(team.hackathonScore, 2)} sub="满分 80（性能 40 + Prompt 40）" />
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <section className="rounded-lg border border-sky-200 bg-sky-50/50 p-3 dark:border-sky-500/30 dark:bg-sky-500/5">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold">黑客松 · 性能评测</h3>
                  <Pill>40 分</Pill>
                </div>
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div>
                    <div className="text-xs text-slate-500">原始分</div>
                    <div className="num truncate font-semibold" title={team.performanceRaw ?? undefined}>
                      {team.performanceRaw ?? '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">子榜名次</div>
                    <div className="num font-semibold">{team.performanceRank == null ? '—' : `第 ${team.performanceRank} 名`}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">参考排名分</div>
                    <div className="num font-semibold">{fmtScore(team.performancePointsEst, 1)}</div>
                  </div>
                </div>
              </section>

              <section className="rounded-lg border border-violet-200 bg-violet-50/50 p-3 dark:border-violet-500/30 dark:bg-violet-500/5">
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-sm font-semibold">黑客松 · Agent Prompt</h3>
                  <Pill>40 分</Pill>
                </div>
                <div className="grid grid-cols-3 gap-2 text-sm">
                  <div>
                    <div className="text-xs text-slate-500">原始分</div>
                    <div className="num truncate font-semibold" title={team.promptRaw ?? undefined}>
                      {team.promptRaw ?? '—'}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">子榜名次</div>
                    <div className="num font-semibold">{team.promptRank == null ? '—' : `第 ${team.promptRank} 名`}</div>
                  </div>
                  <div>
                    <div className="text-xs text-slate-500">参考排名分</div>
                    <div className="num font-semibold">{fmtScore(team.promptPointsEst, 1)}</div>
                  </div>
                </div>
              </section>
            </div>

            {(team.preliminaryRank != null || team.playoffRank != null) && (
              <div className="rounded-lg border border-slate-200 p-3 text-sm dark:border-slate-700">
                <div className="mb-1.5 text-xs font-medium text-slate-500">前序阶段成绩（按队伍 groupId {team.groupId} 关联）</div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <span className="text-slate-500">初赛总榜：</span>
                    <span className="num font-medium">
                      {team.preliminaryRank != null ? `第 ${team.preliminaryRank} 名 · ${fmtScore(team.preliminaryScore, 2)} 分` : '—'}
                    </span>
                  </div>
                  <div>
                    <span className="text-slate-500">加赛总榜：</span>
                    <span className="num font-medium">
                      {team.playoffRank != null ? `第 ${team.playoffRank} 名 · ${fmtScore(team.playoffTotalScore, 2)} 分` : team.qualPath === 'preliminary' ? '初赛直通（免赛）' : '—'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            <p className="text-xs leading-relaxed text-slate-400">
              性能原始分 = 静态 QPS + 更新 QPS（8 项 mysqltest 全过准入）；参考排名分按官方公开规则 max(40 − 0.5 × (r − 1), 0) 推算；决赛实时榜总分满分 120 分，最终成绩还包含现场答辩部分（规则与占比待官方答辩前公布）。
            </p>
          </div>
        </div>
      )}
    </dialog>
  );
}
