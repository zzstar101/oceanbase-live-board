import { useId, useMemo, useState } from 'react';
import type { FinalsTeamRow } from '../../shared/finals.ts';
import {
  MIN_GRADED_TEAMS,
  buildFinalsScoreCurve,
  buildLearningTrend,
  fmtProb,
  predictFinalsTeam,
  type FinalsPredictionModel,
  type FinalsTeamPrediction,
} from '../../shared/finals-predict.ts';
import { fmtScore } from '../../shared/format.ts';
import { NO_PROVINCE, provinceShort } from '../../shared/province.ts';
import { useStars } from '../lib/stars.ts';
import { cx, Empty, Pill } from './ui.tsx';

interface TipState {
  x: number;
  y: number;
  text: string;
}

function matchesProvince(t: Pick<FinalsTeamRow, 'province'>, province: string): boolean {
  if (!province) return true;
  if (province === NO_PROVINCE) return !t.province;
  return t.province === province;
}

function SvgTooltip({ tip }: { tip: TipState | null }) {
  if (!tip) return null;
  const below = tip.y < 0.24;
  return (
    <div
      className="pointer-events-none absolute z-20 rounded-md bg-slate-900/92 px-2.5 py-1.5 text-[11px] leading-snug whitespace-pre text-white shadow-lg dark:bg-slate-800/95"
      style={{
        left: `${Math.max(12, Math.min(88, tip.x * 100))}%`,
        top: `${tip.y * 100}%`,
        transform: below ? 'translate(-50%, 10px)' : 'translate(-50%, calc(-100% - 10px))',
      }}
    >
      {tip.text}
    </div>
  );
}

function probPillClass(pred: FinalsTeamPrediction): string {
  if (pred.status === 'finalized') {
    return pred.probTopK >= 1
      ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300'
      : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  }
  if (pred.probTopK >= 0.75) return 'bg-emerald-100 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300';
  if (pred.probTopK >= 0.35) return 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300';
  if (pred.probTopK > 0) return 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300';
  return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
}

/** 决赛「晋级图表」面板：S 型概率曲线、前 20 卡位预期区间、二维象限散点、学习判分走势。 */
export function FinalsChartsPanel({
  teams,
  province,
  prediction,
  onOpen,
}: {
  teams: FinalsTeamRow[];
  province: string;
  prediction: FinalsPredictionModel;
  onOpen: (key: string) => void;
}) {
  const { stars } = useStars();
  const starKeys = useMemo(() => new Set(stars.map((s) => s.key)), [stars]);

  const predMap = useMemo(() => {
    const m = new Map<string, FinalsTeamPrediction>();
    if (prediction.status === 'insufficient') return m;
    for (const t of teams) {
      const p = predictFinalsTeam(prediction, t);
      if (p) m.set(t.key, p);
    }
    return m;
  }, [teams, prediction]);

  const curve = useMemo(() => buildFinalsScoreCurve(prediction), [prediction]);
  const trend = useMemo(() => buildLearningTrend(teams, 5), [teams]);

  if (!teams.length) return <Empty>暂无决赛成绩数据，出分后将展示可视化图表。</Empty>;

  return (
    <div className="space-y-8">
      {prediction.status === 'insufficient' && (
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3.5 py-2.5 text-xs text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          当前已出 {prediction.gradedCount} 队学习分，至少 {MIN_GRADED_TEAMS} 队出分后解锁 S 形概率曲线与前 {prediction.cutoffRank} 卡位区间预测。
        </div>
      )}

      {prediction.status === 'ready' && curve.length > 0 && (
        <ScoreCurveChart
          curve={curve}
          teams={teams}
          province={province}
          prediction={prediction}
          predMap={predMap}
          starKeys={starKeys}
          onOpen={onOpen}
        />
      )}

      {(prediction.status === 'ready' || prediction.status === 'finalized') && (
        <TopContendersRangeChart
          teams={teams}
          province={province}
          prediction={prediction}
          predMap={predMap}
          starKeys={starKeys}
          onOpen={onOpen}
        />
      )}

      <LearningHackathonScatter
        teams={teams}
        province={province}
        prediction={prediction}
        predMap={predMap}
        starKeys={starKeys}
        onOpen={onOpen}
      />

      {trend.length >= 3 && (
        <LearningTrendChart
          trend={trend}
          province={province}
          prediction={prediction}
          starKeys={starKeys}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

// ================================================================ Chart 1: S-Curve
function ScoreCurveChart({
  curve,
  teams,
  province,
  prediction,
  predMap,
  starKeys,
  onOpen,
}: {
  curve: ReturnType<typeof buildFinalsScoreCurve>;
  teams: FinalsTeamRow[];
  province: string;
  prediction: FinalsPredictionModel;
  predMap: Map<string, FinalsTeamPrediction>;
  starKeys: Set<string>;
  onOpen: (key: string) => void;
}) {
  const [tip, setTip] = useState<TipState | null>(null);
  const W = 680;
  const H = 230;
  const PAD = { l: 44, r: 18, t: 20, b: 30 };
  const xMin = curve[0]!.score;
  const xMax = curve[curve.length - 1]!.score;
  const span = Math.max(xMax - xMin, 1);
  const sx = (s: number) => PAD.l + ((s - xMin) / span) * (W - PAD.l - PAD.r);
  const sy = (p: number) => PAD.t + (1 - Math.max(0, Math.min(1, p))) * (H - PAD.t - PAD.b);

  const step = span > 16 ? 2 : 1;
  const xTicks: number[] = [];
  for (let t = Math.ceil(xMin); t <= Math.floor(xMax); t += step) xTicks.push(t);

  const pathTopK = curve.map((pt, i) => `${i ? 'L' : 'M'}${sx(pt.score).toFixed(1)},${sy(pt.probTopK).toFixed(1)}`).join('');
  const pathStrict = curve.map((pt, i) => `${i ? 'L' : 'M'}${sx(pt.score).toFixed(1)},${sy(pt.probStrictTopK).toFixed(1)}`).join('');
  const areaTopK = `${pathTopK}L${sx(xMax).toFixed(1)},${sy(0).toFixed(1)}L${sx(xMin).toFixed(1)},${sy(0).toFixed(1)}Z`;

  const gradedDots = useMemo(
    () =>
      teams
        .filter((t) => t.learningRank != null && t.totalScore >= xMin && t.totalScore <= xMax)
        .map((t) => ({ team: t, pred: predMap.get(t.key) }))
        .filter((x): x is { team: FinalsTeamRow; pred: FinalsTeamPrediction } => Boolean(x.pred))
        .sort((a, b) => Number(starKeys.has(a.team.key)) - Number(starKeys.has(b.team.key))),
    [teams, predMap, starKeys, xMin, xMax],
  );

  const p10 = prediction.cutoffP10;
  const pMed = prediction.cutoffMedian;
  const p90 = prediction.cutoffP90;

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="card-title">总分 → 前 {prediction.cutoffRank} 晋级概率 S 曲线</h3>
        {pMed != null && (
          <Pill tone="brand">
            预测第 {prediction.cutoffRank} 名线 {fmtScore(pMed, 1)} 分（80% 区间 {fmtScore(p10, 1)}~{fmtScore(p90, 1)}）
          </Pill>
        )}
      </div>

      <div className="relative rounded-lg border border-slate-200/80 bg-slate-50/40 p-2 dark:border-slate-800 dark:bg-slate-900/30">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" onMouseLeave={() => setTip(null)}>
          {p10 != null && p90 != null && (
            <rect
              x={sx(Math.max(xMin, p10))}
              y={PAD.t}
              width={Math.max(2, sx(Math.min(xMax, p90)) - sx(Math.max(xMin, p10)))}
              height={H - PAD.t - PAD.b}
              className="fill-amber-400/15"
            />
          )}

          {[0, 0.25, 0.5, 0.75, 1].map((p) => (
            <g key={p}>
              <line
                x1={PAD.l}
                x2={W - PAD.r}
                y1={sy(p)}
                y2={sy(p)}
                className={p === 0.5 ? 'stroke-slate-300 dark:stroke-slate-600' : 'stroke-slate-200 dark:stroke-slate-800'}
                strokeDasharray={p === 0 ? undefined : '3 3'}
              />
              <text x={PAD.l - 6} y={sy(p) + 3.5} textAnchor="end" className="num fill-slate-400 text-[10px]">
                {Math.round(p * 100)}%
              </text>
            </g>
          ))}

          {xTicks.map((v) => (
            <text key={v} x={sx(v)} y={H - 9} textAnchor="middle" className="num fill-slate-400 text-[10px]">
              {v}
            </text>
          ))}

          <path d={areaTopK} className="fill-brand-500/12 dark:fill-brand-400/15" />
          <path d={pathStrict} fill="none" className="stroke-emerald-500" strokeWidth={1.75} strokeDasharray="4 3" />
          <path d={pathTopK} fill="none" className="stroke-brand-600 dark:stroke-brand-400" strokeWidth={2.5} strokeLinejoin="round" />

          {pMed != null && pMed >= xMin && pMed <= xMax && (
            <g>
              <line
                x1={sx(pMed)}
                x2={sx(pMed)}
                y1={PAD.t}
                y2={H - PAD.b}
                className="stroke-rose-500/80"
                strokeWidth={1.5}
                strokeDasharray="4 3"
              />
              <text x={sx(pMed) + 4} y={PAD.t + 11} className="num fill-rose-600 text-[10px] font-medium dark:fill-rose-400">
                中位线 {fmtScore(pMed, 1)}
              </text>
            </g>
          )}

          {curve.map((pt, i) => (
            <circle
              key={i}
              cx={sx(pt.score)}
              cy={sy(pt.probTopK)}
              r={8}
              fill="transparent"
              onMouseEnter={() =>
                setTip({
                  x: sx(pt.score) / W,
                  y: sy(pt.probTopK) / H,
                  text: `总分 ${fmtScore(pt.score, 1)}\n进前 ${prediction.cutoffRank} 概率 ${fmtProb(pt.probTopK)}\n不靠并列稳前 ${prediction.cutoffRank} ${fmtProb(pt.probStrictTopK)}`,
                })
              }
            />
          ))}

          {gradedDots.map(({ team, pred }) => {
            const starred = starKeys.has(team.key);
            const inProv = matchesProvince(team, province);
            const cxPos = sx(team.totalScore);
            const cyPos = sy(pred.probTopK);
            const alignEnd = cxPos / W > 0.72;
            return (
              <g
                key={team.key}
                className={cx('cursor-pointer', !inProv && !starred && 'opacity-25')}
                onClick={() => onOpen(team.key)}
                onMouseEnter={() =>
                  setTip({
                    x: cxPos / W,
                    y: cyPos / H,
                    text: `${starred ? '★ ' : ''}${team.name}\n总分 ${fmtScore(team.totalScore, 1)}（当前 #${team.rank}）\n前 ${prediction.cutoffRank} 概率 ${fmtProb(pred.probTopK)} · 预计 #${pred.expectedRank.toFixed(1)}`,
                  })
                }
              >
                {starred && <circle cx={cxPos} cy={cyPos} r={8} className="fill-amber-400/25 stroke-amber-500/70" strokeWidth={1} />}
                <circle
                  cx={cxPos}
                  cy={cyPos}
                  r={starred ? 5.2 : 3.8}
                  className={cx(
                    starred
                      ? 'fill-amber-500 stroke-white dark:stroke-slate-900'
                      : 'fill-brand-600 stroke-white hover:fill-brand-500 dark:fill-brand-400 dark:stroke-slate-900',
                  )}
                  strokeWidth={1.5}
                />
                {starred && (
                  <text
                    x={alignEnd ? cxPos - 9 : cxPos + 9}
                    y={cyPos + 3.5}
                    textAnchor={alignEnd ? 'end' : 'start'}
                    className="fill-amber-700 text-[10px] font-semibold dark:fill-amber-300"
                  >
                    ★ {team.name}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        <SvgTooltip tip={tip} />
      </div>

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="flex items-center gap-1.5">
          <i className="h-0.5 w-3.5 bg-brand-600 dark:bg-brand-400" /> 进前 {prediction.cutoffRank} 概率（含并列）
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-0.5 w-3.5 border-t-2 border-dashed border-emerald-500" /> 不靠并列稳前 {prediction.cutoffRank}
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-2.5 w-3 bg-amber-400/25" /> 第 {prediction.cutoffRank} 名线 80% 区间
        </span>
        <span className="flex items-center gap-1.5">
          <i className="size-2 rounded-full bg-brand-600 dark:bg-brand-400" /> 已出分队伍（点击看详情）
        </span>
      </div>
    </section>
  );
}

// ================================================================ Chart 2: Top 20 Range Race
function TopContendersRangeChart({
  teams,
  province,
  prediction,
  predMap,
  starKeys,
  onOpen,
}: {
  teams: FinalsTeamRow[];
  province: string;
  prediction: FinalsPredictionModel;
  predMap: Map<string, FinalsTeamPrediction>;
  starKeys: Set<string>;
  onOpen: (key: string) => void;
}) {
  const estCenterRaw = prediction.rawMedian ?? prediction.meanRaw ?? 85;
  const p10Raw = prediction.rawP10 ?? estCenterRaw;
  const p90Raw = prediction.rawP90 ?? estCenterRaw;

  const entries = useMemo(() => {
    const estScore = (t: FinalsTeamRow) =>
      t.learningRank != null ? t.totalScore : t.hackathonScore + estCenterRaw * 0.4;
    const ordered = teams
      .slice()
      .sort((a, b) => estScore(b) - estScore(a) || b.hackathonScore - a.hackathonScore || a.rank - b.rank)
      .map((t, idx) => ({ team: t, estRank: idx + 1, center: estScore(t) }));
    const picked = ordered.filter((x, idx) => idx < 28 || starKeys.has(x.team.key));
    return picked.map((x) => {
      const graded = x.team.learningRank != null;
      const lo = graded ? x.team.totalScore : x.team.hackathonScore + p10Raw * 0.4;
      const hi = graded ? x.team.totalScore : x.team.hackathonScore + p90Raw * 0.4;
      return {
        ...x,
        graded,
        lo,
        hi,
        pred: predMap.get(x.team.key) ?? null,
      };
    });
  }, [teams, estCenterRaw, p10Raw, p90Raw, starKeys, predMap]);

  if (!entries.length) return null;

  let rawMin = Number.POSITIVE_INFINITY;
  let rawMax = Number.NEGATIVE_INFINITY;
  for (const e of entries) {
    if (e.lo < rawMin) rawMin = e.lo;
    if (e.hi > rawMax) rawMax = e.hi;
  }
  if (prediction.cutoffP10 != null) rawMin = Math.min(rawMin, prediction.cutoffP10);
  if (prediction.cutoffP90 != null) rawMax = Math.max(rawMax, prediction.cutoffP90);
  const minX = Math.max(0, Math.floor(rawMin - 1.5));
  const maxX = Math.min(120, Math.max(minX + 4, Math.ceil(rawMax + 1.5)));
  const pct = (v: number) => `${Math.max(0, Math.min(100, ((v - minX) / (maxX - minX)) * 100)).toFixed(2)}%`;

  const p10 = prediction.cutoffP10;
  const pMed = prediction.cutoffMedian;
  const p90 = prediction.cutoffP90;
  const tickCount = 5;
  const ticks = Array.from({ length: tickCount }, (_, i) => minX + ((maxX - minX) * i) / (tickCount - 1));

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="card-title">前 {prediction.cutoffRank} 卡位赛 · 终榜预期区间</h3>
        <span className="text-xs text-slate-500 dark:text-slate-400">
          按预期终榜分排序（实心点 = 学习分已定 · 琥珀横条 = 未出分 80% 预测区间 {fmtScore(p10Raw, 0)}~{fmtScore(p90Raw, 0)} 原始分）
        </span>
      </div>

      <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
        <div className="grid grid-cols-[9.5rem_minmax(0,1fr)_4.5rem] items-center border-b border-slate-200 bg-slate-50/80 px-3 py-1.5 text-[11px] text-slate-500 sm:grid-cols-[13rem_minmax(0,1fr)_5rem] dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-400">
          <span>队伍（点击看详情）</span>
          <div className="relative h-4">
            {ticks.map((v, i) => (
              <span
                key={i}
                className={cx(
                  'num absolute top-0',
                  i === 0 ? 'translate-x-0' : i === tickCount - 1 ? '-translate-x-full' : '-translate-x-1/2',
                )}
                style={{ left: pct(v) }}
              >
                {fmtScore(v, 0)}
              </span>
            ))}
          </div>
          <span className="text-right">前 {prediction.cutoffRank} 概率</span>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
          {entries.map(({ team, estRank, graded, lo, hi, center, pred }) => {
            const starred = starKeys.has(team.key);
            const inProv = matchesProvince(team, province);
            const leftNum = ((center - minX) / (maxX - minX)) * 100;
            const loPct = ((lo - minX) / (maxX - minX)) * 100;
            const hiPct = ((hi - minX) / (maxX - minX)) * 100;
            const labelLeft = leftNum > 82;
            return (
              <div
                key={team.key}
                onClick={() => onOpen(team.key)}
                className={cx(
                  'grid cursor-pointer grid-cols-[9.5rem_minmax(0,1fr)_4.5rem] items-center px-3 transition-colors hover:bg-brand-50/50 sm:grid-cols-[13rem_minmax(0,1fr)_5rem] dark:hover:bg-brand-500/10',
                  starred && 'bg-amber-50/70 dark:bg-amber-400/10',
                  !inProv && !starred && 'opacity-45',
                )}
              >
                <div className="flex min-w-0 items-center gap-1.5 py-1.5 pr-2">
                  <span
                    className={cx(
                      'num w-5 shrink-0 text-right text-[11px]',
                      estRank <= prediction.cutoffRank ? 'font-semibold text-emerald-600 dark:text-emerald-400' : 'text-slate-400',
                    )}
                  >
                    {estRank}
                  </span>
                  {starred && <span className="shrink-0 text-xs text-amber-500">★</span>}
                  <span className="truncate text-xs font-medium text-slate-800 dark:text-slate-200" title={team.name}>
                    {team.name}
                  </span>
                  {!graded && (
                    <span className="hidden shrink-0 rounded bg-amber-100/80 px-1 text-[10px] text-amber-700 sm:inline dark:bg-amber-500/20 dark:text-amber-300">
                      未出
                    </span>
                  )}
                  {province && inProv && team.province && (
                    <span className="hidden shrink-0 text-[10px] text-brand-600 md:inline dark:text-brand-300">
                      {provinceShort(team.province)}
                    </span>
                  )}
                </div>

                <div className="relative h-8">
                  {p10 != null && p90 != null && (
                    <div
                      className="pointer-events-none absolute inset-y-0 bg-amber-400/15"
                      style={{ left: pct(p10), width: `max(2px, calc(${pct(p90)} - ${pct(p10)}))` }}
                    />
                  )}
                  {pMed != null && (
                    <div
                      className="pointer-events-none absolute inset-y-0 border-l border-dashed border-rose-500/75"
                      style={{ left: pct(pMed) }}
                    />
                  )}

                  {!graded && (
                    <div
                      className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full bg-amber-400/45 dark:bg-amber-400/35"
                      style={{
                        left: `${Math.max(0, Math.min(100, loPct)).toFixed(2)}%`,
                        width: `${Math.max(0.8, Math.min(100, hiPct) - Math.max(0, loPct)).toFixed(2)}%`,
                      }}
                    />
                  )}

                  <div
                    className={cx(
                      'absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full',
                      graded
                        ? starred
                          ? 'bg-amber-500 ring-2 ring-amber-400/40'
                          : 'bg-brand-600 dark:bg-brand-400'
                        : 'border-2 border-amber-500 bg-white dark:bg-slate-900',
                    )}
                    style={{ left: pct(center) }}
                  />

                  <span
                    className={cx(
                      'num pointer-events-none absolute top-1/2 -translate-y-1/2 text-[10px] text-slate-500 dark:text-slate-400',
                      labelLeft ? '-translate-x-full pr-2' : 'pl-2',
                    )}
                    style={{ left: graded ? pct(center) : pct(labelLeft ? lo : hi) }}
                  >
                    {graded ? fmtScore(center, 1) : `~${fmtScore(center, 1)}`}
                  </span>
                </div>

                <div className="flex justify-end py-1.5">
                  {pred ? (
                    <span className={cx('badge num text-[11px] font-medium', probPillClass(pred))}>
                      {fmtProb(pred.probTopK)}
                    </span>
                  ) : (
                    <span className="text-xs text-slate-400">—</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

// ================================================================ Chart 3: 2D Scatter
function LearningHackathonScatter({
  teams,
  province,
  prediction,
  predMap,
  starKeys,
  onOpen,
}: {
  teams: FinalsTeamRow[];
  province: string;
  prediction: FinalsPredictionModel;
  predMap: Map<string, FinalsTeamPrediction>;
  starKeys: Set<string>;
  onOpen: (key: string) => void;
}) {
  const [showProjected, setShowProjected] = useState(true);
  const [tip, setTip] = useState<TipState | null>(null);
  const clipId = useId();

  const W = 680;
  const H = 320;
  const PAD = { l: 42, r: 44, t: 18, b: 32 };
  const plotW = W - PAD.l - PAD.r;
  const plotH = H - PAD.t - PAD.b;

  const xMax = Math.max(80, ...teams.map((t) => Math.ceil(t.hackathonScore / 5) * 5));
  const yMax = 40;
  const sx = (x: number) => PAD.l + (x / xMax) * plotW;
  const sy = (y: number) => PAD.t + (1 - y / yMax) * plotH;

  const top20Score = useMemo(() => {
    const ordered = teams.slice().sort((a, b) => b.totalScore - a.totalScore);
    return ordered[Math.min(ordered.length, prediction.cutoffRank) - 1]?.totalScore ?? 80;
  }, [teams, prediction.cutoffRank]);
  const cutoffLine = prediction.cutoffMedian ?? top20Score;

  const isoLevels = [60, 70, 80, 90, 100, 110];
  const graded = useMemo(
    () =>
      teams
        .filter((t) => t.learningRank != null)
        .sort((a, b) => Number(starKeys.has(a.key)) - Number(starKeys.has(b.key))),
    [teams, starKeys],
  );
  const ungraded = useMemo(
    () =>
      teams
        .filter((t) => t.learningRank == null)
        .sort((a, b) => Number(starKeys.has(a.key)) - Number(starKeys.has(b.key))),
    [teams, starKeys],
  );

  const projY = (prediction.meanRaw ?? 85) * 0.4;
  const projY10 = (prediction.rawP10 ?? prediction.meanRaw ?? 85) * 0.4;
  const projY90 = (prediction.rawP90 ?? prediction.meanRaw ?? 85) * 0.4;
  const canProject = showProjected && prediction.ungradedCount > 0 && prediction.meanRaw != null;

  // Polygon for x + y >= cutoffLine within [0, xMax] x [0, 40] (clipped by clipPath)
  const shadePoly = `${sx(cutoffLine - 40).toFixed(1)},${sy(40).toFixed(1)} ${sx(xMax).toFixed(1)},${sy(40).toFixed(1)} ${sx(xMax).toFixed(1)},${sy(0).toFixed(1)} ${sx(cutoffLine).toFixed(1)},${sy(0).toFixed(1)}`;

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="card-title">学习分 × 黑客松分 二维分布图</h3>
          <span className="text-xs text-slate-500 dark:text-slate-400">斜虚线为等总分线（学习 + 黑客松）</span>
        </div>
        {prediction.ungradedCount > 0 && prediction.meanRaw != null && (
          <button
            type="button"
            className="chip px-2.5 py-1 text-xs"
            aria-pressed={showProjected}
            onClick={() => setShowProjected((v) => !v)}
          >
            显示未出分队伍投影
          </button>
        )}
      </div>

      <div className="relative rounded-lg border border-slate-200/80 bg-slate-50/40 p-2 dark:border-slate-800 dark:bg-slate-900/30">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" onMouseLeave={() => setTip(null)}>
          <defs>
            <clipPath id={clipId}>
              <rect x={PAD.l} y={PAD.t} width={plotW} height={plotH} />
            </clipPath>
          </defs>

          {[0, 10, 20, 30, 40].map((y) => (
            <g key={y}>
              <line x1={PAD.l} x2={W - PAD.r} y1={sy(y)} y2={sy(y)} className="stroke-slate-200 dark:stroke-slate-800" strokeDasharray="2 3" />
              <text x={PAD.l - 6} y={sy(y) + 3.5} textAnchor="end" className="num fill-slate-400 text-[10px]">
                {y}
              </text>
              <text x={W - PAD.r + 6} y={sy(y) + 3.5} textAnchor="start" className="num fill-slate-400 text-[10px]">
                {Math.round(y / 0.4)}
              </text>
            </g>
          ))}

          {Array.from({ length: Math.floor(xMax / 10) + 1 }, (_, i) => i * 10).map((x) => (
            <g key={x}>
              <line x1={sx(x)} x2={sx(x)} y1={PAD.t} y2={H - PAD.b} className="stroke-slate-200 dark:stroke-slate-800" strokeDasharray="2 3" />
              <text x={sx(x)} y={H - 10} textAnchor="middle" className="num fill-slate-400 text-[10px]">
                {x}
              </text>
            </g>
          ))}

          <g clipPath={`url(#${clipId})`}>
            <polygon points={shadePoly} className="fill-emerald-500/8 dark:fill-emerald-400/10" />

            {isoLevels.map((lvl) => {
              const xTop = lvl - 40;
              const xBot = lvl;
              return (
                <g key={lvl}>
                  <line
                    x1={sx(xTop)}
                    y1={sy(40)}
                    x2={sx(xBot)}
                    y2={sy(0)}
                    className="stroke-slate-300/70 dark:stroke-slate-700/80"
                    strokeDasharray="3 3"
                  />
                </g>
              );
            })}

            <line
              x1={sx(cutoffLine - 40)}
              y1={sy(40)}
              x2={sx(cutoffLine)}
              y2={sy(0)}
              className="stroke-rose-500/85"
              strokeWidth={1.75}
              strokeDasharray="5 3"
            />
          </g>

          {isoLevels.map((lvl) => {
            const xTop = lvl - 40;
            if (xTop < 4 || xTop > xMax - 2) return null;
            return (
              <text key={`lbl-${lvl}`} x={sx(xTop)} y={PAD.t + 10} textAnchor="middle" className="num fill-slate-400 text-[9px]">
                {lvl}
              </text>
            );
          })}
          {cutoffLine >= 42 && cutoffLine <= xMax && (
            <text
              x={sx(cutoffLine) - 4}
              y={H - PAD.b - 6}
              textAnchor="end"
              className="num fill-rose-600 text-[10px] font-medium dark:fill-rose-400"
            >
              线 {fmtScore(cutoffLine, 1)}
            </text>
          )}

          {canProject &&
            ungraded.map((t) => {
              const starred = starKeys.has(t.key);
              const inProv = matchesProvince(t, province);
              const px = sx(t.hackathonScore);
              const py = sy(projY);
              const pred = predMap.get(t.key);
              const dim = !inProv && !starred;
              return (
                <g
                  key={`proj-${t.key}`}
                  className={cx('cursor-pointer', dim && 'opacity-15')}
                  onClick={() => onOpen(t.key)}
                  onMouseEnter={() =>
                    setTip({
                      x: px / W,
                      y: py / H,
                      text: `${starred ? '★ ' : ''}${t.name}（未出学习分 · 投影）\n黑客松 ${fmtScore(t.hackathonScore, 1)} · 预期学习 ~${fmtScore(projY, 1)}${pred ? `\n前 ${prediction.cutoffRank} 概率 ${fmtProb(pred.probTopK)}` : ''}`,
                    })
                  }
                >
                  {t.hackathonScore >= 40 && (
                    <line
                      x1={px}
                      x2={px}
                      y1={sy(projY90)}
                      y2={sy(projY10)}
                      className="stroke-amber-400/45"
                      strokeWidth={1.5}
                    />
                  )}
                  <circle
                    cx={px}
                    cy={py}
                    r={starred ? 5 : 3.5}
                    className="fill-white/80 stroke-amber-500 dark:fill-slate-900/80"
                    strokeWidth={starred ? 2 : 1.4}
                  />
                  {starred && (
                    <text x={px + 7} y={py + 3} className="fill-amber-700 text-[10px] font-semibold dark:fill-amber-300">
                      ★ {t.name}
                    </text>
                  )}
                </g>
              );
            })}

          {graded.map((t) => {
            const starred = starKeys.has(t.key);
            const inProv = matchesProvince(t, province);
            const px = sx(t.hackathonScore);
            const py = sy(t.learningScore);
            const aboveLine = t.totalScore >= cutoffLine - 1e-9;
            const pred = predMap.get(t.key);
            const alignEnd = px / W > 0.72;
            return (
              <g
                key={t.key}
                className={cx('cursor-pointer', !inProv && !starred && 'opacity-20')}
                onClick={() => onOpen(t.key)}
                onMouseEnter={() =>
                  setTip({
                    x: px / W,
                    y: py / H,
                    text: `${starred ? '★ ' : ''}${t.name}${t.school ? `（${t.school}）` : ''}\n黑客松 ${fmtScore(t.hackathonScore, 1)} + 学习 ${fmtScore(t.learningScore, 1)} = ${fmtScore(t.totalScore, 1)}${pred ? `\n前 ${prediction.cutoffRank} 概率 ${fmtProb(pred.probTopK)} · 预计 #${pred.expectedRank.toFixed(1)}` : ''}`,
                  })
                }
              >
                {starred && <circle cx={px} cy={py} r={8} className="fill-amber-400/25 stroke-amber-500" strokeWidth={1.2} />}
                <circle
                  cx={px}
                  cy={py}
                  r={starred ? 5.2 : 4}
                  className={cx(
                    starred
                      ? 'fill-amber-500 stroke-white dark:stroke-slate-900'
                      : aboveLine
                        ? 'fill-emerald-600 stroke-white dark:fill-emerald-400 dark:stroke-slate-900'
                        : 'fill-brand-600 stroke-white dark:fill-brand-400 dark:stroke-slate-900',
                  )}
                  strokeWidth={1.3}
                />
                {starred && (
                  <text
                    x={alignEnd ? px - 8 : px + 8}
                    y={py + 3}
                    textAnchor={alignEnd ? 'end' : 'start'}
                    className="fill-amber-700 text-[10px] font-semibold dark:fill-amber-300"
                  >
                    ★ {t.name}
                  </text>
                )}
              </g>
            );
          })}

          <text x={PAD.l + plotW / 2} y={H - 1} textAnchor="middle" className="fill-slate-400 text-[10px]">
            黑客松得分（满分 80）
          </text>
          <text x={PAD.l} y={11} className="fill-slate-400 text-[10px]">
            学习得分（40）
          </text>
          <text x={W - PAD.r} y={11} textAnchor="end" className="fill-slate-400 text-[10px]">
            原始分（100）
          </text>
        </svg>
        <SvgTooltip tip={tip} />
      </div>

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="flex items-center gap-1.5">
          <i className="size-2.5 rounded-full bg-emerald-600 dark:bg-emerald-400" /> 已出分 · 在预测线之上
        </span>
        <span className="flex items-center gap-1.5">
          <i className="size-2.5 rounded-full bg-brand-600 dark:bg-brand-400" /> 已出分 · 预测线之下
        </span>
        {canProject && (
          <span className="flex items-center gap-1.5">
            <i className="size-2.5 rounded-full border-2 border-amber-500 bg-white dark:bg-slate-900" /> 未出分按均值投影（竖线 = 80% 区间）
          </span>
        )}
        <span className="flex items-center gap-1.5">
          <i className="h-0.5 w-3.5 border-t-2 border-dashed border-rose-500" /> 前 {prediction.cutoffRank} 预测等分线
        </span>
      </div>
    </section>
  );
}

// ================================================================ Chart 4: Learning Grading Trend
function LearningTrendChart({
  trend,
  province,
  prediction,
  starKeys,
  onOpen,
}: {
  trend: ReturnType<typeof buildLearningTrend>;
  province: string;
  prediction: FinalsPredictionModel;
  starKeys: Set<string>;
  onOpen: (key: string) => void;
}) {
  const [tip, setTip] = useState<TipState | null>(null);
  const W = 680;
  const H = 220;
  const PAD = { l: 40, r: 18, t: 18, b: 34 };

  const n = trend.length;
  const minObs = Math.min(...trend.map((x) => x.raw));
  const yMin = Math.max(0, Math.min(75, Math.floor((minObs - 3) / 5) * 5));
  const yMax = 100;
  const ySpan = Math.max(yMax - yMin, 5);
  const sx = (idx: number) => PAD.l + (n <= 1 ? 0.5 : (idx - 1) / (n - 1)) * (W - PAD.l - PAD.r);
  const sy = (raw: number) => PAD.t + (1 - (raw - yMin) / ySpan) * (H - PAD.t - PAD.b);

  const yTicks: number[] = [];
  for (let y = Math.ceil(yMin / 5) * 5; y <= 100; y += 5) yTicks.push(y);

  const mean = prediction.meanRaw ?? trend.reduce((s, x) => s + x.raw, 0) / n;
  const std = prediction.stdRaw ?? 0;
  const recent10 = n >= 15 ? trend.slice(-10).reduce((s, x) => s + x.raw, 0) / 10 : null;
  const earlier = n >= 15 ? trend.slice(0, -10).reduce((s, x) => s + x.raw, 0) / (n - 10) : null;

  const rollingPath = trend
    .map((pt, i) => `${i ? 'L' : 'M'}${sx(pt.index).toFixed(1)},${sy(pt.rollingAvg).toFixed(1)}`)
    .join('');

  const xTickIndices = useMemo(() => {
    const count = Math.min(n, 6);
    const set = new Set<number>();
    for (let i = 0; i < count; i++) {
      set.add(Math.round((i * (n - 1)) / Math.max(1, count - 1)));
    }
    return [...set];
  }, [n]);

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="card-title">学习原始分判分走势（按队名顺序 · 5 队滑动均值）</h3>
        <Pill tone="slate">已出分 {n} 队</Pill>
        <Pill tone="brand">全局均 {fmtScore(mean, 1)}</Pill>
        {recent10 != null && earlier != null && (
          <Pill tone={recent10 < earlier - 2 ? 'amber' : recent10 > earlier + 2 ? 'green' : 'slate'}>
            近 10 队均 {fmtScore(recent10, 1)}（前段 {fmtScore(earlier, 1)}）
          </Pill>
        )}
      </div>

      <div className="relative rounded-lg border border-slate-200/80 bg-slate-50/40 p-2 dark:border-slate-800 dark:bg-slate-900/30">
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full" onMouseLeave={() => setTip(null)}>
          {std > 0 && (
            <rect
              x={PAD.l}
              y={sy(Math.min(100, mean + std))}
              width={W - PAD.l - PAD.r}
              height={Math.max(1, sy(Math.max(yMin, mean - std)) - sy(Math.min(100, mean + std)))}
              className="fill-brand-500/8 dark:fill-brand-400/10"
            />
          )}

          {yTicks.map((y) => (
            <g key={y}>
              <line x1={PAD.l} x2={W - PAD.r} y1={sy(y)} y2={sy(y)} className="stroke-slate-200 dark:stroke-slate-800" strokeDasharray="3 3" />
              <text x={PAD.l - 6} y={sy(y) + 3.5} textAnchor="end" className="num fill-slate-400 text-[10px]">
                {y}
              </text>
            </g>
          ))}

          <line x1={PAD.l} x2={W - PAD.r} y1={sy(mean)} y2={sy(mean)} className="stroke-brand-500/60" strokeDasharray="4 3" />

          {xTickIndices.map((idx) => {
            const pt = trend[idx]!;
            const shortName = pt.team.name.length > 7 ? `${pt.team.name.slice(0, 6)}…` : pt.team.name;
            return (
              <text key={pt.index} x={sx(pt.index)} y={H - 10} textAnchor="middle" className="fill-slate-400 text-[9px]">
                #{pt.index} {shortName}
              </text>
            );
          })}

          <path d={rollingPath} fill="none" className="stroke-rose-500" strokeWidth={2} strokeLinejoin="round" />

          {trend.map((pt) => {
            const starred = starKeys.has(pt.team.key);
            const inProv = matchesProvince(pt.team, province);
            const px = sx(pt.index);
            const py = sy(pt.raw);
            return (
              <g
                key={pt.team.key}
                className={cx('cursor-pointer', !inProv && !starred && 'opacity-20')}
                onClick={() => onOpen(pt.team.key)}
                onMouseEnter={() =>
                  setTip({
                    x: px / W,
                    y: py / H,
                    text: `${starred ? '★ ' : ''}#${pt.index} ${pt.team.name}\n学习原始分 ${fmtScore(pt.raw, 0)}（折算 ${fmtScore(pt.team.learningScore, 1)}）\n5 队滑动均值 ${fmtScore(pt.rollingAvg, 1)}`,
                  })
                }
              >
                {starred && <circle cx={px} cy={py} r={8} className="fill-amber-400/25 stroke-amber-500" strokeWidth={1.2} />}
                <circle
                  cx={px}
                  cy={py}
                  r={starred ? 5.2 : 3.5}
                  className={cx(
                    starred
                      ? 'fill-amber-500 stroke-white dark:stroke-slate-900'
                      : 'fill-brand-600/80 stroke-white hover:fill-brand-500 dark:fill-brand-400/80 dark:stroke-slate-900',
                  )}
                  strokeWidth={1.2}
                />
                {starred && (
                  <text x={px} y={Math.max(PAD.t + 10, py - 9)} textAnchor="middle" className="fill-amber-700 text-[10px] font-semibold dark:fill-amber-300">
                    ★ {pt.team.name}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        <SvgTooltip tip={tip} />
      </div>

      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400">
        <span className="flex items-center gap-1.5">
          <i className="size-2 rounded-full bg-brand-600 dark:bg-brand-400" /> 各队学习原始分（按下标/ASCII 判分顺序）
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-0.5 w-3.5 bg-rose-500" /> 5 队滑动均值
        </span>
        <span className="flex items-center gap-1.5">
          <i className="h-2.5 w-3 bg-brand-500/15" /> 全局均值 ±1σ 区间
        </span>
      </div>
    </section>
  );
}
