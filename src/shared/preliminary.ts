// 初赛赛道白名单与非初赛题目过滤（防止加赛 600081、决赛学习 600083 及后续黑客松题目混入初赛快照）。

/** 加赛题：由 playoff/* 接口提供，不能混进普通赛道榜快照。 */
export const PLAYOFF_QUESTION_ID = 600081;

/** 决赛-学习部分：由 finals/* 与独立题面接口提供，不能混进初赛赛道榜快照。 */
export const FINAL_LEARNING_QUESTION_ID = 600083;

/** 决赛-黑客松部分：由 finals/* 与独立题面接口提供，不能混进初赛赛道榜快照。 */
export const FINAL_HACKATHON_QUESTION_ID = 600085;

/** campId=21 初赛全部 11 道赛题（已定稿，不含加赛与决赛）。 */
export const PRELIMINARY_QUESTION_IDS = new Set<number>([
  600069,
  600070,
  600071,
  600072,
  600073,
  600074,
  600075,
  600076,
  600077,
  600078,
  600080,
]);

export const NON_PRELIMINARY_QUESTION_IDS = new Set<number>([
  PLAYOFF_QUESTION_ID,
  FINAL_LEARNING_QUESTION_ID,
  FINAL_HACKATHON_QUESTION_ID,
]);

/** 解析逗号分隔的正整数 ID 列表（如 campDetail.preCompetitionIds / finalCompetitionIds）。 */
export function parseIdList(raw: unknown): Set<number> {
  const out = new Set<number>();
  if (typeof raw !== 'string') return out;
  for (const part of raw.split(',')) {
    const n = Number(part.trim());
    if (Number.isSafeInteger(n) && n > 0) out.add(n);
  }
  return out;
}

/** 兜底识别尚未加入静态 ID 集合的新增决赛 / 黑客松题目名称。 */
export function isFinalsQuestionName(name: string | undefined): boolean {
  return /^(?:决赛|黑客松)/.test((name ?? '').trim());
}

/**
 * 过滤出属于初赛的题目列表：
 * - 始终排除已知非初赛 ID（600081 / 600083）、finalCompetitionIds 及「决赛 / 黑客松」开头题目；
 * - 优先使用上游 campDetail.preCompetitionIds；
 * - 若未取到 campDetail，在 campId=21 且存在真实初赛题 ID 时收窄到 11 题白名单；
 * - 保留测试用合成 ID（如 1 或 600100..600110），避免影响单测夹具。
 */
export function filterPreliminaryQuestions<T extends { id: number; name?: string }>(
  questions: T[],
  opts?: {
    campId?: number;
    preCompetitionIds?: Set<number> | null;
    finalCompetitionIds?: Set<number> | null;
  },
): T[] {
  const campId = opts?.campId ?? 21;
  const preIds = opts?.preCompetitionIds;
  const finalIds = opts?.finalCompetitionIds;
  const base = questions.filter(
    (q) => !NON_PRELIMINARY_QUESTION_IDS.has(q.id) && !finalIds?.has(q.id) && !isFinalsQuestionName(q.name),
  );
  if (preIds?.size) {
    return base.filter((q) => preIds.has(q.id));
  }
  if (campId === 21 && base.some((q) => PRELIMINARY_QUESTION_IDS.has(q.id))) {
    return base.filter((q) => PRELIMINARY_QUESTION_IDS.has(q.id));
  }
  return base;
}

/** 过滤快照中的初赛榜单（保留 total 与合法初赛赛道，客户端/MCP 兜底隔离旧缓存或旧推送帧）。 */
export function filterPreliminaryBoards<
  T extends { id: string; kind?: string; questionId: number | null; title?: string },
>(boards: T[], campId = 21): T[] {
  const qidOf = (b: T): number | null => {
    if (b.questionId != null) return b.questionId;
    const m = /^q([1-9]\d{0,11})$/.exec(b.id);
    return m ? Number(m[1]) : null;
  };
  const hasRealPrelim =
    campId === 21 && boards.some((b) => {
      const qid = qidOf(b);
      return qid != null && PRELIMINARY_QUESTION_IDS.has(qid);
    });
  return boards.filter((b) => {
    if (b.id === 'total' || b.kind === 'total') return true;
    const qid = qidOf(b);
    if (qid == null) return false;
    if (NON_PRELIMINARY_QUESTION_IDS.has(qid)) return false;
    if (isFinalsQuestionName(b.title)) return false;
    if (hasRealPrelim) return PRELIMINARY_QUESTION_IDS.has(qid);
    return true;
  });
}
