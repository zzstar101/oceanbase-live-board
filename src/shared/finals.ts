// 决赛榜共享模型：高精度十进制排序、1,1,3 并列排名、跨阶段补全（初赛/加赛）、快照差分。
import { rowKey } from './insights.ts';
import type { Board, FinalsBoardKey, FinalsRow, PlayoffRow, Row } from './types.ts';

export const FINALS_LEARNING_START_AT = Date.parse('2026-12-02T00:00:00+08:00');
export const FINALS_LEARNING_END_AT = Date.parse('2026-12-05T00:00:00+08:00');
export const FINALS_HACKATHON_RELEASE_AT = Date.parse('2026-12-05T08:00:00+08:00');
export const FINALS_HACKATHON_END_AT = Date.parse('2026-12-06T00:00:00+08:00');
export const FINALS_LEARNING_REVIEW_END_AT = Date.parse('2026-12-07T00:00:00+08:00');

export const FINALS_OFFICIAL_URL = 'https://open.oceanbase.com/competition/final';
export const FINALS_LEARNING_URL = 'https://open.oceanbase.com/train/detail/21?questionId=600083';
export const FINALS_HACKATHON_URL = 'https://open.oceanbase.com/train/detail/21?questionId=600085';
export const FINALS_RULES_URL = 'https://oceanbase.yuque.com/org-wiki-obtech-vh7w9r/hc3pio/ev10379kbn5y9he7';
export const FINALS_HACKATHON_DOC_URL = 'https://oceanbase.yuque.com/org-wiki-obtech-vh7w9r/hc3pio/zpei7a818plbmoc3';
export const FINALS_SELFTEST_DOC_URL = 'https://oceanbase.yuque.com/org-wiki-obtech-vh7w9r/hc3pio/scfrvek3bvp9wnfu';

/** 决赛默认关注线：全国奖项共 20 支队伍（1+1+2+3+13）。 */
export const FINALS_CUTOFF_RANK = 20;

const EPS = 1e-9;

/** 拆分非负十进制数字串为 [整数去前导0, 小数去尾随0]，对齐官方决赛榜高精度排序逻辑。 */
export function splitDecimal(raw: string): [string, string] {
  const s = raw.trim();
  const [intRaw = '0', fracRaw = ''] = s.split('.');
  return [intRaw.replace(/^0+/, '') || '0', fracRaw.replace(/0+$/, '')];
}

/** 升序比较两个非负十进制数字串（避免 JS Number 精度丢失）。 */
export function compareDecimalAsc(a: string, b: string): number {
  const [ai, af] = splitDecimal(a);
  const [bi, bf] = splitDecimal(b);
  if (ai.length !== bi.length) return ai.length - bi.length;
  if (ai !== bi) return ai < bi ? -1 : 1;
  if (af !== bf) return af < bf ? -1 : 1;
  return 0;
}

/** 降序比较两个非负十进制数字串。 */
export function compareDecimalDesc(a: string, b: string): number {
  return compareDecimalAsc(b, a);
}

/** 官方算分规则：排名分 = max(40 - 0.5 * (rank - 1), 0)。 */
export function finalsRankPoints(rank: number | null): number | null {
  if (rank == null || !Number.isFinite(rank) || rank <= 0) return null;
  return Math.max(40 - 0.5 * (rank - 1), 0);
}

/** 按公式 learningScore = raw * 0.4 反推学习部分原始百分制得分（仅用于参考展示）。 */
export function finalsLearningRawEstimate(learningScore: number): number {
  return Math.round((learningScore / 0.4) * 100) / 100;
}

export type FinalsQualificationPath = 'preliminary' | 'playoff' | 'unknown';

export interface FinalsTeamMeta {
  school: string;
  advisor: string;
  province: string;
  qualPath: FinalsQualificationPath;
  preliminaryRank: number | null;
  preliminaryScore: number | null;
  playoffRank: number | null;
  playoffTotalScore: number | null;
}

export interface FinalsTeamRow {
  key: string;
  groupId: number;
  name: string;
  schoolNames: string[];
  school: string;
  advisor: string;
  province: string;
  rank: number;
  totalScore: number;
  learningScore: number;
  hackathonScore: number;
  recalcRank: number;
  recalcHackathonScore: number;
  recalcTotalScore: number;
  performanceRaw: string | null;
  performanceScore: number | null;
  performanceRank: number | null;
  performancePointsEst: number | null;
  promptRaw: string | null;
  promptScore: number | null;
  promptRank: number | null;
  promptPointsEst: number | null;
  qualPath: FinalsQualificationPath;
  preliminaryRank: number | null;
  preliminaryScore: number | null;
  playoffRank: number | null;
  playoffTotalScore: number | null;
}

export interface FinalsChange {
  key: string;
  groupId: number;
  name: string;
  school: string;
  province: string;
  prevRank: number | null;
  rank: number;
  prevTotalScore: number | null;
  totalScore: number;
  prevLearningScore: number | null;
  learningScore: number;
  prevHackathonScore: number | null;
  hackathonScore: number;
  prevPerformanceRaw: string | null;
  performanceRaw: string | null;
  prevPromptRaw: string | null;
  promptRaw: string | null;
  kind: 'new' | 'up' | 'down' | 'rank';
  at: number;
}

export const finalsTeamKey = (groupId: number): string => `g${groupId}`;

/**
 * 从初赛快照（总榜 + 赛道榜）和加赛榜按 groupId 关联队伍档案与晋级路径：
 * - 严格只用 groupId 匹配，不用队名或 userId；
 * - 初赛总榜前 50 行为「初赛直通」；加赛剔除初赛前 50 后的前 50 行为「加赛晋级」。
 */
export function buildFinalsTeamMeta(
  boards: Board[],
  playoffRows?: PlayoffRow[] | null,
): Map<number, FinalsTeamMeta> {
  const out = new Map<number, FinalsTeamMeta>();
  const ensure = (groupId: number): FinalsTeamMeta => {
    let cur = out.get(groupId);
    if (!cur) {
      cur = {
        school: '',
        advisor: '',
        province: '',
        qualPath: 'unknown',
        preliminaryRank: null,
        preliminaryScore: null,
        playoffRank: null,
        playoffTotalScore: null,
      };
      out.set(groupId, cur);
    }
    return cur;
  };

  const ordered = boards.slice().sort((a, b) => Number(b.kind === 'total') - Number(a.kind === 'total'));
  const prelimTop50Groups = new Set<number>();

  for (const board of ordered) {
    board.rows.forEach((r, idx) => {
      if (r.groupId == null) return;
      const cur = ensure(r.groupId);
      cur.school ||= r.school;
      cur.advisor ||= r.advisor;
      cur.province ||= r.province;
      if (board.kind === 'total') {
        if (cur.preliminaryRank == null) cur.preliminaryRank = r.rank > 0 ? r.rank : idx + 1;
        if (cur.preliminaryScore == null) cur.preliminaryScore = r.score;
        if (idx < 50) {
          prelimTop50Groups.add(r.groupId);
          cur.qualPath = 'preliminary';
        }
      }
    });
  }

  if (playoffRows?.length) {
    const eligible = playoffRows
      .filter((r) => r.groupId != null && !prelimTop50Groups.has(r.groupId))
      .slice()
      .sort(
        (a, b) =>
          (a.combinedRank ?? Number.POSITIVE_INFINITY) - (b.combinedRank ?? Number.POSITIVE_INFINITY) ||
          (b.totalScore ?? Number.NEGATIVE_INFINITY) - (a.totalScore ?? Number.NEGATIVE_INFINITY),
      );
    let rankCount = 0;
    for (const r of eligible) {
      if (r.groupId == null) continue;
      const cur = ensure(r.groupId);
      if (cur.playoffRank == null) cur.playoffRank = r.combinedRank;
      if (cur.playoffTotalScore == null) cur.playoffTotalScore = r.totalScore;
      if (r.combinedRank != null) {
        rankCount++;
        if (rankCount <= 50 && cur.qualPath === 'unknown') {
          cur.qualPath = 'playoff';
        }
      }
    }
  }

  return out;
}

function computeDecimalRanks(
  rows: FinalsRow[],
  pick: (r: FinalsRow) => string | null,
): Map<number, number> {
  const ranked = rows
    .map((r, index) => ({ r, index, raw: pick(r) }))
    .filter((x): x is { r: FinalsRow; index: number; raw: string } => x.raw != null)
    .sort((a, b) => compareDecimalDesc(a.raw, b.raw) || a.index - b.index);
  const out = new Map<number, number>();
  let curRank = 0;
  ranked.forEach((item, idx) => {
    if (idx === 0 || compareDecimalDesc(ranked[idx - 1]!.raw, item.raw) !== 0) {
      curRank = idx + 1;
    }
    out.set(item.r.groupId, curRank);
  });
  return out;
}

/** 构造前端/导出/MCP 共用的决赛队伍行，计算子题并列排名、参考排名分与去重重算总分，并按 groupId 补齐元数据。 */
export function buildFinalsTeams(
  rows: FinalsRow[],
  meta?: Map<number, FinalsTeamMeta> | null,
): FinalsTeamRow[] {
  const perfRanks = computeDecimalRanks(rows, (r) => r.performanceRaw);
  const promptRanks = computeDecimalRanks(rows, (r) => r.promptRaw);
  const base = rows.map((r) => {
    const m = meta?.get(r.groupId);
    const performanceRank = perfRanks.get(r.groupId) ?? null;
    const promptRank = promptRanks.get(r.groupId) ?? null;
    const performancePointsEst = finalsRankPoints(performanceRank);
    const promptPointsEst = finalsRankPoints(promptRank);
    const recalcHackathonScore = Math.round(((performancePointsEst ?? 0) + (promptPointsEst ?? 0)) * 100) / 100;
    const recalcTotalScore = Math.round((r.learningScore + recalcHackathonScore) * 100) / 100;
    return {
      key: finalsTeamKey(r.groupId),
      groupId: r.groupId,
      name: r.groupName,
      schoolNames: r.schoolNames,
      school: r.schoolNames.filter(Boolean).join('、') || m?.school || '',
      advisor: m?.advisor ?? '',
      province: m?.province ?? '',
      rank: r.rank,
      totalScore: r.totalScore,
      learningScore: r.learningScore,
      hackathonScore: r.hackathonScore,
      recalcRank: r.rank,
      recalcHackathonScore,
      recalcTotalScore,
      performanceRaw: r.performanceRaw,
      performanceScore: r.performanceScore,
      performanceRank,
      performancePointsEst,
      promptRaw: r.promptRaw,
      promptScore: r.promptScore,
      promptRank,
      promptPointsEst,
      qualPath: m?.qualPath ?? 'unknown',
      preliminaryRank: m?.preliminaryRank ?? null,
      preliminaryScore: m?.preliminaryScore ?? null,
      playoffRank: m?.playoffRank ?? null,
      playoffTotalScore: m?.playoffTotalScore ?? null,
    };
  });
  const recalcRanks = new Map<number, number>();
  const recalcOrdered = base
    .slice()
    .sort((a, b) => b.recalcTotalScore - a.recalcTotalScore || a.rank - b.rank || a.groupId - b.groupId);
  let curRecalcRank = 0;
  recalcOrdered.forEach((t, idx) => {
    if (idx === 0 || Math.abs(recalcOrdered[idx - 1]!.recalcTotalScore - t.recalcTotalScore) > EPS) {
      curRecalcRank = idx + 1;
    }
    recalcRanks.set(t.groupId, curRecalcRank);
  });
  return base.map((t) => ({ ...t, recalcRank: recalcRanks.get(t.groupId) ?? t.rank }));
}

/** 按指定子榜视图排序与过滤（性能/Prompt 仅保留已有该项成绩的队伍，并用十进制高精度降序）。 */
export function finalsTabTeams(teams: FinalsTeamRow[], tab: FinalsBoardKey): FinalsTeamRow[] {
  if (tab === 'total') {
    return teams
      .slice()
      .sort((a, b) => a.rank - b.rank || b.totalScore - a.totalScore || a.name.localeCompare(b.name, 'zh-CN'));
  }
  if (tab === 'recalc') {
    return teams
      .slice()
      .sort(
        (a, b) =>
          a.recalcRank - b.recalcRank ||
          b.recalcTotalScore - a.recalcTotalScore ||
          b.recalcHackathonScore - a.recalcHackathonScore ||
          a.rank - b.rank ||
          a.name.localeCompare(b.name, 'zh-CN'),
      );
  }
  const pick = tab === 'performance' ? (t: FinalsTeamRow) => t.performanceRaw : (t: FinalsTeamRow) => t.promptRaw;
  return teams
    .map((t, index) => ({ t, index, raw: pick(t) }))
    .filter((x): x is { t: FinalsTeamRow; index: number; raw: string } => x.raw != null)
    .sort((a, b) => compareDecimalDesc(a.raw, b.raw) || a.index - b.index)
    .map((x) => x.t);
}

export function finalsTabRank(t: FinalsTeamRow, tab: FinalsBoardKey): number | null {
  if (tab === 'total') return t.rank;
  if (tab === 'recalc') return t.recalcRank;
  if (tab === 'performance') return t.performanceRank;
  return t.promptRank;
}

export function finalsTabScore(t: FinalsTeamRow, tab: FinalsBoardKey): number | null {
  if (tab === 'total') return t.totalScore;
  if (tab === 'recalc') return t.recalcTotalScore;
  if (tab === 'performance') return t.performanceScore;
  return t.promptScore;
}

export function searchFinalsTeams(rows: FinalsTeamRow[], q: string | undefined): FinalsTeamRow[] {
  const words = (q || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = `${r.name}\n${r.school}\n${r.advisor}\n${r.province}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** 转为通用 Row，供 ScoreDist / RegionPanel / ProvinceMap / StarButton 复用；不编造时间戳。 */
export function finalsTeamToRow(t: FinalsTeamRow, tab: FinalsBoardKey = 'total', index = 0): Row {
  const score = finalsTabScore(t, tab);
  return {
    rank: finalsTabRank(t, tab) ?? index + 1,
    name: t.name,
    school: t.school,
    advisor: t.advisor,
    province: t.province,
    score,
    rawScore: score == null ? null : Math.round(score * 1000),
    bestSubmit: null,
    updated: null,
    userId: null,
    groupId: t.groupId,
    recordId: null,
  };
}

/** 比较两次决赛快照差异，供实时动态与高亮提示使用（官方无提交时间，使用本地检测时刻）。 */
export function diffFinalsTeams(
  prev: FinalsTeamRow[],
  next: FinalsTeamRow[],
  detectedAt: number,
): FinalsChange[] {
  if (!prev.length || !next.length) return [];
  const old = new Map(prev.map((t) => [t.key, t]));
  const out: FinalsChange[] = [];

  for (const t of next) {
    const p = old.get(t.key);
    let kind: FinalsChange['kind'];
    if (!p) {
      kind = 'new';
    } else {
      const totalDiff = t.totalScore - p.totalScore;
      const learnDiff = t.learningScore - p.learningScore;
      const hackDiff = t.hackathonScore - p.hackathonScore;
      const perfChanged = t.performanceRaw !== p.performanceRaw;
      const promptChanged = t.promptRaw !== p.promptRaw;
      if (totalDiff > EPS) {
        kind = 'up';
      } else if (totalDiff < -EPS) {
        kind = 'down';
      } else if (Math.abs(learnDiff) > EPS || Math.abs(hackDiff) > EPS || perfChanged || promptChanged) {
        const subUp =
          learnDiff > EPS ||
          hackDiff > EPS ||
          (t.performanceRaw != null && (p.performanceRaw == null || compareDecimalDesc(t.performanceRaw, p.performanceRaw) < 0)) ||
          (t.promptRaw != null && (p.promptRaw == null || compareDecimalDesc(t.promptRaw, p.promptRaw) < 0));
        kind = subUp ? 'up' : 'down';
      } else if (p.rank !== t.rank) {
        kind = 'rank';
      } else {
        continue;
      }
    }

    out.push({
      key: t.key,
      groupId: t.groupId,
      name: t.name,
      school: t.school,
      province: t.province,
      prevRank: p ? p.rank : null,
      rank: t.rank,
      prevTotalScore: p ? p.totalScore : null,
      totalScore: t.totalScore,
      prevLearningScore: p ? p.learningScore : null,
      learningScore: t.learningScore,
      prevHackathonScore: p ? p.hackathonScore : null,
      hackathonScore: t.hackathonScore,
      prevPerformanceRaw: p ? p.performanceRaw : null,
      performanceRaw: t.performanceRaw,
      prevPromptRaw: p ? p.promptRaw : null,
      promptRaw: t.promptRaw,
      kind,
      at: detectedAt,
    });
  }

  out.sort((a, b) => {
    const ar = a.kind === 'rank' ? 1 : 0;
    const br = b.kind === 'rank' ? 1 : 0;
    if (ar !== br) return ar - br;
    return a.rank - b.rank || a.name.localeCompare(b.name, 'zh-CN');
  });
  return out;
}

export function finalsRowKeyFromRow(r: Row): string {
  return rowKey(r);
}
