// 决赛（finals）数据源：公开决赛总榜/子榜 + 已发现的决赛赛题 + 学习部分提测配置。
//
// 公开接口（免登录，2026-12-03 验证）：
//   榜单      GET /testplatform/finals/publicLeaderboard?campId=21
//   题目列表  GET /testplatform/question/webQueryTestPlatformQuestionList?rpcFromType=0&campId=21&pageSize=200&pageNo=1
//   提测配置  GET /testplatform/taskrecord/submissionOptions?questionId=600083
import {
  FINAL_HACKATHON_QUESTION_ID,
  FINAL_LEARNING_QUESTION_ID,
  PLAYOFF_QUESTION_ID,
  PRELIMINARY_QUESTION_IDS,
  isFinalsQuestionName,
} from '../shared/preliminary.ts';
import type {
  FinalsBoardKey,
  FinalsLeaderboard,
  FinalsPayload,
  FinalsQuestionInfo,
  FinalsRow,
} from '../shared/types.ts';
import { getPlayoffSubmission } from './playoff.ts';
import { cached, errMsg, getCampDetail, getConfig, getJson, getQuestions, trackSource } from './upstream.ts';

const FINALS_BOARD_KEYS: FinalsBoardKey[] = ['total', 'learning', 'performance', 'prompt'];
/** 决赛榜短缓存 10 秒，配合 Worker 10s/30s 边缘缓存与前端 15 秒轮询。 */
const FINALS_TTL_MS = 10_000;

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

function decimalStr(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return null;
    return String(v);
  }
  if (typeof v === 'string') {
    const s = v.trim();
    return /^\d+(?:\.\d+)?$/.test(s) ? s : null;
  }
  return null;
}

function nonNegNum(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? v : null;
  if (typeof v === 'string') {
    const s = v.trim();
    if (!/^\d+(?:\.\d+)?$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= 0 ? n : null;
  }
  return null;
}

export const isFinalsBoardKey = (v: unknown): v is FinalsBoardKey =>
  typeof v === 'string' && (FINALS_BOARD_KEYS as string[]).includes(v);

export function normalizeFinalsRow(rec: any): FinalsRow | null {
  if (!rec || typeof rec !== 'object') return null;
  const rank = Number(rec.rank);
  const groupId = Number(rec.groupId);
  if (!Number.isSafeInteger(rank) || rank <= 0 || !Number.isSafeInteger(groupId) || groupId <= 0) return null;
  const totalScore = nonNegNum(rec.totalScore);
  const learningScore = nonNegNum(rec.learningScore);
  const hackathonScore = nonNegNum(rec.hackathonScore);
  if (totalScore == null || learningScore == null || hackathonScore == null) return null;
  const performanceRaw = decimalStr(rec.performanceRaw);
  const promptRaw = decimalStr(rec.promptRaw);
  const perfNum = performanceRaw == null ? null : Number(performanceRaw);
  const promptNum = promptRaw == null ? null : Number(promptRaw);
  const schoolNames = Array.isArray(rec.schoolNames)
    ? rec.schoolNames
        .filter((s: unknown): s is string => typeof s === 'string')
        .map((s: string) => s.trim())
        .filter(Boolean)
    : [];
  return {
    rank,
    groupId,
    groupName: str(rec.groupName) || `队伍 #${groupId}`,
    schoolNames,
    totalScore,
    learningScore,
    hackathonScore,
    performanceRaw,
    performanceScore: perfNum != null && Number.isFinite(perfNum) ? perfNum : null,
    promptRaw,
    promptScore: promptNum != null && Number.isFinite(promptNum) ? promptNum : null,
  };
}

export function normalizeFinalsLeaderboard(rec: any, campId = getConfig().campId): FinalsLeaderboard {
  const published = Boolean(rec?.published);
  const seen = new Set<number>();
  const rows: FinalsRow[] = [];
  if (published && Array.isArray(rec?.rows)) {
    for (const raw of rec.rows) {
      const r = normalizeFinalsRow(raw);
      if (!r || seen.has(r.groupId)) continue;
      seen.add(r.groupId);
      rows.push(r);
    }
  }
  return {
    campId: nonNegNum(rec?.campId) ?? campId,
    published,
    rows,
    error: null,
    stale: false,
    at: Date.now(),
  };
}

// ---------------------------------------------------------------- upstream

export async function fetchFinalsLeaderboard(campId = getConfig().campId): Promise<FinalsLeaderboard> {
  const data = await getJson('/testplatform/finals/publicLeaderboard', { campId });
  return normalizeFinalsLeaderboard(data, campId);
}

const emptyLeaderboard = (error: string | null, campId = getConfig().campId): FinalsLeaderboard => ({
  campId,
  published: false,
  rows: [],
  error,
  stale: false,
  at: 0,
});

export async function getFinalsLeaderboard({ force = false } = {}): Promise<FinalsLeaderboard> {
  const campId = getConfig().campId;
  try {
    const c = await cached('finals:leaderboard', () => fetchFinalsLeaderboard(campId), force ? 0 : FINALS_TTL_MS);
    return { ...c.value, error: c.error, stale: c.stale, at: c.at };
  } catch (err) {
    return emptyLeaderboard(errMsg(err), campId);
  }
}

/** 识别决赛相关赛题（600083 学习部分及后续上线的黑客松题），不参与初赛榜单抓取。 */
export async function getFinalsQuestions({ force = false } = {}): Promise<FinalsQuestionInfo[]> {
  const campId = getConfig().campId;
  const [questionsC, campDetailC] = await Promise.all([
    getQuestions({ force }),
    getCampDetail({ force }).catch(() => null),
  ]);
  const preIds = campDetailC?.value.preCompetitionIds;
  const finalIds = campDetailC?.value.finalCompetitionIds;
  return questionsC.value
    .filter((q) => {
      if (q.id === PLAYOFF_QUESTION_ID || PRELIMINARY_QUESTION_IDS.has(q.id)) return false;
      if (q.id === FINAL_LEARNING_QUESTION_ID || q.id === FINAL_HACKATHON_QUESTION_ID) return true;
      if (finalIds?.has(q.id)) return true;
      if (isFinalsQuestionName(q.name)) return true;
      return campId === 21 && !preIds?.has(q.id);
    })
    .map((q) => ({
      id: q.id,
      name: q.name,
      introduce: q.introduce ?? null,
      source: trackSource(campId, q.id),
    }));
}

/** 决赛页首屏数据：公开决赛榜 + 决赛赛题列表 + 学习/黑客松提测配置。 */
export async function getFinalsPayload({ force = false } = {}): Promise<FinalsPayload> {
  const [leaderboard, questions, learningSubmission, hackathonSubmission] = await Promise.all([
    getFinalsLeaderboard({ force }),
    getFinalsQuestions({ force }).catch(() => []),
    getPlayoffSubmission(FINAL_LEARNING_QUESTION_ID, { force }).catch(() => null),
    getPlayoffSubmission(FINAL_HACKATHON_QUESTION_ID, { force }).catch(() => null),
  ]);
  return {
    leaderboard,
    questions,
    learningSubmission: learningSubmission?.value ?? null,
    hackathonSubmission: hackathonSubmission?.value ?? null,
    generatedAt: new Date().toISOString(),
  };
}
