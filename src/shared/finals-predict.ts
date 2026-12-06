// 决赛前 20 名实时晋级概率预测：基于已出分队伍学习分分布（自适应边界反射高斯 KDE）与精确泊松二项分布动态规划（Poisson-Binomial DP）。
import { FINALS_CUTOFF_RANK, type FinalsTeamRow } from './finals.ts';

const EPS = 1e-9;
export const MIN_GRADED_TEAMS = 5;
const KDE_BW_MIN = 1.2;
const KDE_BW_MAX = 2.5;
const KDE_BW_SCALE = 4.7;
const KDE_LOCAL_LAMBDA_MIN = 0.45;
const KDE_LOCAL_LAMBDA_MAX = 1.6;
const KDE_LOCAL_BW_MIN = 0.8;

interface DiscreteDist {
  support: { s: number; p: number }[];
  /** tailGe[k] = sum_{s >= k} P(s), 长度 102（0..101）。 */
  tailGe: Float64Array;
}

export interface FinalsContenderThreat {
  key: string;
  groupId: number;
  name: string;
  school: string;
  hackathonScore: number;
  needLearningScore: number;
  needRawScore: number;
  pBeat: number;
  pTie: number;
}

export interface FinalsRankProb {
  rank: number;
  prob: number;
}

export interface FinalsTeamPrediction {
  status: 'insufficient' | 'ready' | 'finalized';
  cutoffRank: number;
  isGraded: boolean;
  probTopK: number;
  probStrictTopK: number;
  probLow: number;
  probHigh: number;
  expectedRank: number;
  fixedAbove: number;
  fixedTied: number;
  maxAllowedContenders: number;
  contenders: FinalsContenderThreat[];
  needRawFor50: number | null;
  rankDist: FinalsRankProb[];
}

interface PredictionInternals {
  graded: FinalsTeamRow[];
  ungraded: FinalsTeamRow[];
  dist: DiscreteDist | null;
  distUp: DiscreteDist | null;
  distDown: DiscreteDist | null;
}

export interface FinalsPredictionModel {
  status: 'insufficient' | 'ready' | 'finalized';
  cutoffRank: number;
  totalTeams: number;
  gradedCount: number;
  ungradedCount: number;
  meanRaw: number | null;
  stdRaw: number | null;
  minRaw: number | null;
  maxRaw: number | null;
  rawP10: number | null;
  rawMedian: number | null;
  rawP90: number | null;
  cutoffMedian: number | null;
  cutoffP10: number | null;
  cutoffP90: number | null;
  /** 内部预计算数据，供 predictFinalsTeam 复用。 */
  readonly _internal: PredictionInternals;
}

function distQuantile(dist: DiscreteDist, q: number): number {
  for (let s = 0; s <= 100; s++) {
    if (1 - dist.tailGe[s + 1]! >= q - EPS) return s;
  }
  return 100;
}

function baseBandwidth(n: number): number {
  if (n <= 1) return KDE_BW_MAX;
  return Math.max(KDE_BW_MIN, Math.min(KDE_BW_MAX, KDE_BW_SCALE * Math.pow(n, -1 / 3)));
}

/** 围绕 [0, 100] 分数边界做对称反射的高斯核（消除边界质量外漏）。 */
function reflectedGaussian(x: number, center: number, bw: number): number {
  const z0 = (x - center) / bw;
  const zL = (x + 1 + center) / bw;
  const zR = (x - 201 + center) / bw;
  return Math.exp(-0.5 * z0 * z0) + Math.exp(-0.5 * zL * zL) + Math.exp(-0.5 * zR * zR);
}

/** Abramson 两阶段自适应带宽边界反射 KDE（在 [0, 100] 上逐样本单位归一化）。 */
function buildKdeDist(raws: number[], shift = 0): DiscreteDist {
  const n = raws.length;
  const weights = new Float64Array(101);
  let sum = 0;

  if (n > 0) {
    const h0 = baseBandwidth(n);
    const centers = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      centers[i] = Math.max(0, Math.min(100, raws[i]! + shift));
    }

    const pilot = new Float64Array(n);
    let logSum = 0;
    for (let i = 0; i < n; i++) {
      const x = centers[i]!;
      let d = 0;
      for (let j = 0; j < n; j++) {
        d += reflectedGaussian(x, centers[j]!, h0);
      }
      const p = Math.max(1e-12, d / n);
      pilot[i] = p;
      logSum += Math.log(p);
    }
    const geoMean = Math.exp(logSum / n);

    const tmp = new Float64Array(101);
    for (let i = 0; i < n; i++) {
      const c = centers[i]!;
      const lam = Math.max(KDE_LOCAL_LAMBDA_MIN, Math.min(KDE_LOCAL_LAMBDA_MAX, Math.pow(pilot[i]! / geoMean, -0.5)));
      const hi = Math.max(KDE_LOCAL_BW_MIN, h0 * lam);
      let ksum = 0;
      for (let s = 0; s <= 100; s++) {
        const v = reflectedGaussian(s, c, hi);
        tmp[s] = v;
        ksum += v;
      }
      for (let s = 0; s <= 100; s++) {
        const normalized = tmp[s]! / ksum;
        weights[s] = weights[s]! + normalized;
        sum += normalized;
      }
    }
  } else {
    weights.fill(1);
    sum = 101;
  }

  const support: { s: number; p: number }[] = [];
  let activeSum = 0;
  for (let s = 0; s <= 100; s++) {
    const p = weights[s]! / sum;
    if (p >= 1e-7) {
      support.push({ s, p });
      activeSum += p;
    }
  }

  const probs = new Float64Array(101);
  for (const item of support) {
    item.p /= activeSum;
    probs[item.s] = item.p;
  }

  const tailGe = new Float64Array(102);
  let acc = 0;
  for (let s = 100; s >= 0; s--) {
    acc += probs[s]!;
    tailGe[s] = Math.min(1, acc);
  }
  tailGe[0] = 1;
  tailGe[101] = 0;

  return { support, tailGe };
}

function probStrictGt(dist: DiscreteDist, hackScore: number, targetScore: number): number {
  if (hackScore + 40 <= targetScore + EPS) return 0;
  const sMin = Math.floor((targetScore - hackScore + EPS) / 0.4) + 1;
  if (sMin <= 0) return 1;
  if (sMin > 100) return 0;
  return dist.tailGe[sMin]!;
}

function probGe(dist: DiscreteDist, hackScore: number, targetScore: number): number {
  if (hackScore + 40 < targetScore - EPS) return 0;
  const sMin = Math.ceil((targetScore - hackScore - EPS) / 0.4);
  if (sMin <= 0) return 1;
  if (sMin > 100) return 0;
  return dist.tailGe[sMin]!;
}

/** 精确计算泊松二项分布 PMF：maxIndex 指定时仅维护 0..maxIndex 项（绝不影响前缀值）。 */
function poissonBinomialDP(probs: number[], maxIndex?: number): number[] {
  let dp = [1];
  for (let idx = 0; idx < probs.length; idx++) {
    const p = probs[idx]!;
    if (p <= 0) continue;
    if (p >= 1) {
      dp.unshift(0);
      if (maxIndex != null && dp.length > maxIndex + 1) dp.length = maxIndex + 1;
      continue;
    }
    const len = maxIndex == null ? dp.length + 1 : Math.min(dp.length + 1, maxIndex + 1);
    const next = new Array<number>(len).fill(0);
    const q = 1 - p;
    for (let k = 0; k < len; k++) {
      if (k < dp.length) next[k]! += dp[k]! * q;
      if (k > 0 && k - 1 < dp.length) next[k]! += dp[k - 1]! * p;
    }
    dp = next;
  }
  return dp;
}

function probCutoffGe(
  targetScore: number,
  graded: FinalsTeamRow[],
  ungraded: FinalsTeamRow[],
  dist: DiscreteDist,
  cutoffRank: number,
): number {
  let fixedGe = 0;
  for (const r of graded) {
    if (r.totalScore >= targetScore - EPS) fixedGe++;
  }
  if (fixedGe >= cutoffRank) return 1;
  const need = cutoffRank - fixedGe;
  const probs: number[] = [];
  for (const u of ungraded) {
    const p = probGe(dist, u.hackathonScore, targetScore);
    if (p > 0) probs.push(p);
  }
  if (probs.length < need) return 0;
  const dp = poissonBinomialDP(probs, need - 1);
  let probLtNeed = 0;
  for (let k = 0; k < Math.min(need, dp.length); k++) probLtNeed += dp[k]!;
  return Math.max(0, Math.min(1, 1 - probLtNeed));
}

function quantileCutoff(
  q: number,
  maxStep: number,
  graded: FinalsTeamRow[],
  ungraded: FinalsTeamRow[],
  dist: DiscreteDist,
  cutoffRank: number,
): number {
  const target = 1 - q;
  let lo = 0;
  let hi = maxStep;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (probCutoffGe(mid / 10, graded, ungraded, dist, cutoffRank) >= target) lo = mid;
    else hi = mid - 1;
  }
  return lo / 10;
}

/** 构造决赛前 K 名概率预测模型（纯函数，依据当前已出学习分队伍构建经验 KDE 与灵敏度区间）。 */
export function buildFinalsPredictionModel(
  teams: FinalsTeamRow[],
  cutoffRank = FINALS_CUTOFF_RANK,
): FinalsPredictionModel {
  const graded = teams.filter((t) => t.learningRank != null);
  const ungraded = teams.filter((t) => t.learningRank == null);
  const n = graded.length;
  const raws = graded.map((t) => t.learningScore / 0.4);

  const meanRaw = n > 0 ? raws.reduce((a, b) => a + b, 0) / n : null;
  const stdRaw =
    n > 1 && meanRaw != null
      ? Math.sqrt(raws.reduce((s, x) => s + (x - meanRaw) ** 2, 0) / (n - 1))
      : n === 1
        ? 0
        : null;
  const minRaw = n > 0 ? Math.min(...raws) : null;
  const maxRaw = n > 0 ? Math.max(...raws) : null;
  const sortedRaws = n > 0 ? [...raws].sort((a, b) => a - b) : [];
  const empQ = (q: number) => (sortedRaws.length ? sortedRaws[Math.floor((sortedRaws.length - 1) * q)]! : null);

  if (teams.length < cutoffRank) {
    return {
      status: 'insufficient',
      cutoffRank,
      totalTeams: teams.length,
      gradedCount: graded.length,
      ungradedCount: ungraded.length,
      meanRaw,
      stdRaw,
      minRaw,
      maxRaw,
      rawP10: empQ(0.1),
      rawMedian: empQ(0.5),
      rawP90: empQ(0.9),
      cutoffMedian: null,
      cutoffP10: null,
      cutoffP90: null,
      _internal: { graded, ungraded, dist: null, distUp: null, distDown: null },
    };
  }

  if (ungraded.length === 0) {
    const sortedTotals = teams.map((t) => t.totalScore).sort((a, b) => b - a);
    const line = sortedTotals[cutoffRank - 1] ?? null;
    return {
      status: 'finalized',
      cutoffRank,
      totalTeams: teams.length,
      gradedCount: graded.length,
      ungradedCount: 0,
      meanRaw,
      stdRaw,
      minRaw,
      maxRaw,
      rawP10: empQ(0.1),
      rawMedian: empQ(0.5),
      rawP90: empQ(0.9),
      cutoffMedian: line,
      cutoffP10: line,
      cutoffP90: line,
      _internal: { graded, ungraded, dist: null, distUp: null, distDown: null },
    };
  }

  if (n < MIN_GRADED_TEAMS || stdRaw == null) {
    return {
      status: 'insufficient',
      cutoffRank,
      totalTeams: teams.length,
      gradedCount: graded.length,
      ungradedCount: ungraded.length,
      meanRaw,
      stdRaw,
      minRaw,
      maxRaw,
      rawP10: empQ(0.1),
      rawMedian: empQ(0.5),
      rawP90: empQ(0.9),
      cutoffMedian: null,
      cutoffP10: null,
      cutoffP90: null,
      _internal: { graded, ungraded, dist: null, distUp: null, distDown: null },
    };
  }

  const se = stdRaw / Math.sqrt(n);
  const delta = 1.645 * se;
  const dist = buildKdeDist(raws, 0);
  const distUp = buildKdeDist(raws, delta);
  const distDown = buildKdeDist(raws, -delta);
  const maxStep = Math.max(1200, ...teams.map((t) => Math.ceil((t.hackathonScore + 40) * 10)));

  return {
    status: 'ready',
    cutoffRank,
    totalTeams: teams.length,
    gradedCount: graded.length,
    ungradedCount: ungraded.length,
    meanRaw,
    stdRaw,
    minRaw,
    maxRaw,
    rawP10: distQuantile(dist, 0.1),
    rawMedian: distQuantile(dist, 0.5),
    rawP90: distQuantile(dist, 0.9),
    cutoffP10: quantileCutoff(0.1, maxStep, graded, ungraded, dist, cutoffRank),
    cutoffMedian: quantileCutoff(0.5, maxStep, graded, ungraded, dist, cutoffRank),
    cutoffP90: quantileCutoff(0.9, maxStep, graded, ungraded, dist, cutoffRank),
    _internal: { graded, ungraded, dist, distUp, distDown },
  };
}

interface FixedEvalResult {
  probTopK: number;
  probStrictTopK: number;
  expectedRank: number;
  dpS: number[];
  fixedAbove: number;
  fixedTied: number;
}

function evalFixedScore(
  targetScore: number,
  excludeGroupId: number,
  dist: DiscreteDist,
  graded: FinalsTeamRow[],
  ungraded: FinalsTeamRow[],
  cutoffRank: number,
  opts: { needFullRankDist?: boolean; needStrict?: boolean } = {},
): FixedEvalResult {
  const { needFullRankDist = false, needStrict = true } = opts;
  let fixedAbove = 0;
  let fixedTied = 0;
  for (const r of graded) {
    if (r.groupId === excludeGroupId) continue;
    if (r.totalScore > targetScore + EPS) fixedAbove++;
    else if (Math.abs(r.totalScore - targetScore) <= EPS) fixedTied++;
  }

  const pS: number[] = [];
  const pG: number[] = [];
  let sumPS = 0;
  for (const u of ungraded) {
    if (u.groupId === excludeGroupId) continue;
    const ps = probStrictGt(dist, u.hackathonScore, targetScore);
    if (ps > 0) {
      pS.push(ps);
      sumPS += ps;
    }
    if (needStrict) {
      const pg = probGe(dist, u.hackathonScore, targetScore);
      if (pg > 0) pG.push(pg);
    }
  }

  const expectedRank = 1 + fixedAbove + sumPS;
  const allowS = cutoffRank - 1 - fixedAbove;
  const allowG = cutoffRank - 1 - fixedAbove - fixedTied;

  let dpS: number[];
  let probTopK = 0;
  if (allowS >= 0 || needFullRankDist) {
    dpS = poissonBinomialDP(pS, needFullRankDist ? undefined : allowS);
    for (let k = 0; k <= Math.min(allowS, dpS.length - 1); k++) probTopK += dpS[k]!;
    probTopK = Math.max(0, Math.min(1, probTopK));
  } else {
    dpS = [];
  }

  let probStrictTopK = 0;
  if (needStrict && allowG >= 0) {
    const dpG = poissonBinomialDP(pG, allowG);
    for (let k = 0; k <= Math.min(allowG, dpG.length - 1); k++) probStrictTopK += dpG[k]!;
    probStrictTopK = Math.max(0, Math.min(1, probStrictTopK));
  }

  return { probTopK, probStrictTopK, expectedRank, dpS, fixedAbove, fixedTied };
}

/** 计算单支决赛队伍进入前 K 名的精确概率、期望名次及威胁对手列表。 */
export function predictFinalsTeam(
  model: FinalsPredictionModel,
  team: FinalsTeamRow,
): FinalsTeamPrediction | null {
  if (model.status === 'insufficient') return null;

  const K = model.cutoffRank;
  const isGraded = team.learningRank != null;
  const { graded, ungraded, dist, distUp, distDown } = model._internal;

  if (model.status === 'finalized') {
    let fixedAbove = 0;
    let fixedTied = 0;
    for (const r of graded) {
      if (r.groupId === team.groupId) continue;
      if (r.totalScore > team.totalScore + EPS) fixedAbove++;
      else if (Math.abs(r.totalScore - team.totalScore) <= EPS) fixedTied++;
    }
    const finalRank = 1 + fixedAbove;
    const probTopK = finalRank <= K ? 1 : 0;
    const probStrictTopK = fixedAbove + fixedTied < K ? 1 : 0;
    return {
      status: 'finalized',
      cutoffRank: K,
      isGraded,
      probTopK,
      probStrictTopK,
      probLow: probTopK,
      probHigh: probTopK,
      expectedRank: finalRank,
      fixedAbove,
      fixedTied,
      maxAllowedContenders: K - 1 - fixedAbove,
      contenders: [],
      needRawFor50: null,
      rankDist: [{ rank: finalRank, prob: 1 }],
    };
  }

  if (!dist || !distUp || !distDown) return null;

  if (isGraded) {
    const res = evalFixedScore(team.totalScore, team.groupId, dist, graded, ungraded, K, {
      needFullRankDist: true,
      needStrict: true,
    });
    const resUp = evalFixedScore(team.totalScore, team.groupId, distUp, graded, ungraded, K, { needStrict: false });
    const resDown = evalFixedScore(team.totalScore, team.groupId, distDown, graded, ungraded, K, { needStrict: false });

    const contenders: FinalsContenderThreat[] = ungraded
      .filter((u) => u.groupId !== team.groupId && u.hackathonScore + 40 >= team.totalScore - EPS)
      .sort((a, b) => b.hackathonScore - a.hackathonScore || a.name.localeCompare(b.name, 'zh-CN'))
      .map((u) => {
        const needLearningScore = Math.max(0, Math.round((team.totalScore - u.hackathonScore) * 100) / 100);
        const needRawScore = Math.round((needLearningScore / 0.4) * 100) / 100;
        const pBeat = probStrictGt(dist, u.hackathonScore, team.totalScore);
        const pTie = Math.max(0, probGe(dist, u.hackathonScore, team.totalScore) - pBeat);
        return {
          key: u.key,
          groupId: u.groupId,
          name: u.name,
          school: u.school,
          hackathonScore: u.hackathonScore,
          needLearningScore,
          needRawScore,
          pBeat,
          pTie,
        };
      });

    const rankDist: FinalsRankProb[] = [];
    for (let k = 0; k < res.dpS.length; k++) {
      const prob = res.dpS[k]!;
      if (prob >= 0.005) rankDist.push({ rank: 1 + res.fixedAbove + k, prob });
    }

    return {
      status: 'ready',
      cutoffRank: K,
      isGraded: true,
      probTopK: res.probTopK,
      probStrictTopK: res.probStrictTopK,
      probLow: Math.min(res.probTopK, resUp.probTopK, resDown.probTopK),
      probHigh: Math.max(res.probTopK, resUp.probTopK, resDown.probTopK),
      expectedRank: res.expectedRank,
      fixedAbove: res.fixedAbove,
      fixedTied: res.fixedTied,
      maxAllowedContenders: K - 1 - res.fixedAbove,
      contenders,
      needRawFor50: null,
      rankDist,
    };
  }

  const evalUngraded = (d: DiscreteDist, collectDist: boolean) => {
    let probTopK = 0;
    let probStrictTopK = 0;
    let expectedRank = 0;
    const rankMap = collectDist ? new Map<number, number>() : null;
    for (const item of d.support) {
      const candidateScore = team.hackathonScore + item.s * 0.4;
      const res = evalFixedScore(candidateScore, team.groupId, d, graded, ungraded, K, {
        needFullRankDist: collectDist,
        needStrict: collectDist,
      });
      probTopK += item.p * res.probTopK;
      if (collectDist) {
        probStrictTopK += item.p * res.probStrictTopK;
        expectedRank += item.p * res.expectedRank;
        if (rankMap) {
          for (let k = 0; k < res.dpS.length; k++) {
            const p = item.p * res.dpS[k]!;
            if (p > 0) {
              const r = 1 + res.fixedAbove + k;
              rankMap.set(r, (rankMap.get(r) ?? 0) + p);
            }
          }
        }
      }
    }
    return {
      probTopK: Math.max(0, Math.min(1, probTopK)),
      probStrictTopK: Math.max(0, Math.min(1, probStrictTopK)),
      expectedRank,
      rankMap,
    };
  };

  const r0 = evalUngraded(dist, true);
  const rUp = evalUngraded(distUp, false);
  const rDown = evalUngraded(distDown, false);

  const rankDist: FinalsRankProb[] = [];
  if (r0.rankMap) {
    for (const [rank, prob] of r0.rankMap.entries()) {
      if (prob >= 0.005) rankDist.push({ rank, prob });
    }
    rankDist.sort((a, b) => a.rank - b.rank);
  }

  // 二分查找进入前 K 名概率 ≥ 50% 所需的最低学习原始分
  let needRawFor50: number | null = null;
  if (evalFixedScore(team.hackathonScore + 100 * 0.4, team.groupId, dist, graded, ungraded, K, { needStrict: false }).probTopK >= 0.5) {
    let lo = 0;
    let hi = 100;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const p = evalFixedScore(team.hackathonScore + mid * 0.4, team.groupId, dist, graded, ungraded, K, { needStrict: false }).probTopK;
      if (p >= 0.5) hi = mid;
      else lo = mid + 1;
    }
    needRawFor50 = lo;
  }

  return {
    status: 'ready',
    cutoffRank: K,
    isGraded: false,
    probTopK: r0.probTopK,
    probStrictTopK: r0.probStrictTopK,
    probLow: Math.min(r0.probTopK, rUp.probTopK, rDown.probTopK),
    probHigh: Math.max(r0.probTopK, rUp.probTopK, rDown.probTopK),
    expectedRank: r0.expectedRank,
    fixedAbove: 0,
    fixedTied: 0,
    maxAllowedContenders: 0,
    contenders: [],
    needRawFor50,
    rankDist,
  };
}

export interface FinalsScoreCurvePoint {
  score: number;
  probTopK: number;
  probStrictTopK: number;
}

/** 扫描预测线附近总分区间，输出每 0.5 分对应进入前 K 名的 S 形概率曲线。 */
export function buildFinalsScoreCurve(model: FinalsPredictionModel): FinalsScoreCurvePoint[] {
  const { dist, graded, ungraded } = model._internal;
  if (model.status !== 'ready' || model.cutoffP10 == null || model.cutoffP90 == null || !dist) {
    return [];
  }
  const loHalf = Math.max(0, Math.floor((model.cutoffP10 - 7) * 2));
  const hiHalf = Math.min(240, Math.ceil((model.cutoffP90 + 7) * 2));
  const points: FinalsScoreCurvePoint[] = [];
  for (let h = loHalf; h <= hiHalf; h++) {
    const score = h / 2;
    const res = evalFixedScore(score, -1, dist, graded, ungraded, model.cutoffRank, { needStrict: true });
    points.push({ score, probTopK: res.probTopK, probStrictTopK: res.probStrictTopK });
  }
  return points;
}

export interface FinalsLearningTrendPoint {
  /** 按队名判分顺序的 1-based 序号。 */
  index: number;
  team: FinalsTeamRow;
  raw: number;
  rollingAvg: number;
}

/** 按官方 ASCII/UTF-16 判分顺序整理已出学习分队伍并计算滑动均值，辅助观察打分松紧变化。 */
export function buildLearningTrend(teams: FinalsTeamRow[], windowSize = 5): FinalsLearningTrendPoint[] {
  const w = Math.max(1, Math.floor(windowSize));
  const sorted = teams
    .filter((t) => t.learningRank != null)
    .slice()
    .sort((a, b) => {
      const x = a.name.toLowerCase();
      const y = b.name.toLowerCase();
      return x < y ? -1 : x > y ? 1 : a.groupId - b.groupId;
    });
  const out: FinalsLearningTrendPoint[] = [];
  let sum = 0;
  for (let i = 0; i < sorted.length; i++) {
    const team = sorted[i]!;
    const raw = Math.round((team.learningScore / 0.4) * 100) / 100;
    sum += raw;
    if (i >= w) sum -= out[i - w]!.raw;
    const count = Math.min(i + 1, w);
    out.push({ index: i + 1, team, raw, rollingAvg: Math.round((sum / count) * 100) / 100 });
  }
  return out;
}

export function fmtProb(p: number): string {
  if (!Number.isFinite(p) || p <= 0) return '0%';
  if (p >= 1) return '100%';
  if (p < 0.001) return '<0.1%';
  if (p > 0.999) return '>99.9%';
  return `${(p * 100).toFixed(1)}%`;
}
