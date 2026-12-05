// 决赛榜单变动历史存储（运行时无关：Cloudflare Worker SQLite DO 与本地/测试 bun:sqlite 共用）。
// 仅在规范化内容哈希发生变化时写入新帧；无变动零写入，尽量跑在免费额度内。
import { buildFinalsTeams, diffFinalsTeams } from '../shared/finals.ts';
import { TZ_OFFSET_MS } from '../shared/format.ts';
import type {
  FinalsHistoryFrame,
  FinalsHistoryFrameMeta,
  FinalsHistoryResponse,
  FinalsHistorySummary,
  FinalsHistoryTopTeam,
  FinalsLeaderboard,
  FinalsRow,
} from '../shared/types.ts';

/** 2026-12-06 10:00 +08:00 前（今晚排队评测出分收尾期）保留每分钟高频；之后按白天 10 分钟 / 夜间 2 小时节流。 */
export const FINALS_HISTORY_HIGH_FREQ_END_AT = Date.parse('2026-12-06T10:00:00+08:00');
/** 覆盖至周二（2026-12-08）结束；周三 2026-12-09 00:00 +08:00 起自动停录，不再请求上游或唤醒 DO。 */
export const FINALS_HISTORY_STOP_AT = Date.parse('2026-12-09T00:00:00+08:00');

export type SqlPrimitive = ArrayBuffer | string | number | null;

export interface HistorySql {
  exec<T extends Record<string, SqlPrimitive> = Record<string, SqlPrimitive>>(
    query: string,
    ...bindings: unknown[]
  ): T[];
}

export interface RecordFinalsResult {
  recorded: boolean;
  seq: number;
  changedTeams: number;
  hash: string;
}

export interface FinalsHistoryBackend {
  summary(campId: number): Promise<FinalsHistorySummary>;
  list(campId: number, opts?: { after?: number; limit?: number; includeRows?: boolean }): Promise<FinalsHistoryResponse>;
  exportJsonl(opts?: { after?: number; limit?: number }): Promise<string>;
}

/** 2026-12-06 10:00 前每分钟抓一次；之后北京时间 10:00–22:00 每 10 分钟、其余时段每 2 小时整点抓一次；2026-12-09 00:00 +08:00 起停录。 */
export function shouldRunFinalsCron(nowMs: number): boolean {
  if (!Number.isFinite(nowMs) || nowMs >= FINALS_HISTORY_STOP_AT) return false;
  if (nowMs < FINALS_HISTORY_HIGH_FREQ_END_AT) return true;
  const bjt = new Date(nowMs + TZ_OFFSET_MS);
  const hour = bjt.getUTCHours();
  const minute = bjt.getUTCMinutes();
  // 10:00 ~ 21:50 每 10 分钟一次；22:00 ~ 次日 08:00 每 2 小时整点一次（22:00、00:00、02:00、04:00、06:00、08:00）
  if (hour >= 10 && hour < 22) return minute % 10 === 0;
  return minute === 0 && hour % 2 === 0;
}

/** 生成用于哈希比对的规范化文本（仅包含公开状态与核心名次/分数字段，排除抓取时刻）。 */
export function canonicalFinalsPayload(published: boolean, rows: FinalsRow[]): string {
  const sorted = rows
    .slice()
    .sort((a, b) => a.rank - b.rank || a.groupId - b.groupId)
    .map((r) => [
      r.rank,
      r.groupId,
      r.groupName,
      r.schoolNames,
      r.totalScore,
      r.learningScore,
      r.hackathonScore,
      r.performanceRaw,
      r.promptRaw,
    ]);
  return JSON.stringify([published ? 1 : 0, sorted]);
}

/** 计算决赛公开榜规范化 SHA-256 哈希（64 位小写 hex）。 */
export async function finalsSnapshotHash(published: boolean, rows: FinalsRow[]): Promise<string> {
  const bytes = new TextEncoder().encode(canonicalFinalsPayload(published, rows));
  const buf = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function buildTop3(rows: FinalsRow[]): FinalsHistoryTopTeam[] {
  return rows
    .slice()
    .sort((a, b) => a.rank - b.rank || b.totalScore - a.totalScore || a.groupId - b.groupId)
    .slice(0, 3)
    .map((r) => ({
      rank: r.rank,
      groupId: r.groupId,
      name: r.groupName,
      totalScore: r.totalScore,
    }));
}

type FrameMetaRow = {
  seq: number;
  at: number;
  hash: string;
  published: number;
  team_count: number;
  changed_teams: number;
  top3_json: string;
};

type FrameFullRow = FrameMetaRow & { rows_json: string };

type SummaryQueryRow = {
  cnt: number;
  first_at: number | null;
  last_at: number | null;
  last_seq: number | null;
  approx_bytes: number;
};

function parseMetaRow(row: FrameMetaRow): FinalsHistoryFrameMeta {
  return {
    seq: Number(row.seq),
    at: Number(row.at),
    iso: new Date(Number(row.at)).toISOString(),
    hash: row.hash,
    published: Boolean(row.published),
    teamCount: Number(row.team_count),
    changedTeams: Number(row.changed_teams),
    top3: JSON.parse(row.top3_json) as FinalsHistoryTopTeam[],
  };
}

export class FinalsHistoryStore {
  private lastHash: string | null = null;
  private lastSeq = 0;
  private lastRows: FinalsRow[] = [];
  private lastCheckedAt: number | null = null;

  constructor(private readonly sql: HistorySql) {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS finals_frames (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        hash TEXT NOT NULL,
        published INTEGER NOT NULL,
        team_count INTEGER NOT NULL,
        changed_teams INTEGER NOT NULL,
        top3_json TEXT NOT NULL,
        rows_json TEXT NOT NULL
      )
    `);
    const latest = this.sql.exec<{ seq: number; hash: string; rows_json: string }>(
      'SELECT seq, hash, rows_json FROM finals_frames ORDER BY seq DESC LIMIT 1',
    )[0];
    if (latest) {
      this.lastSeq = Number(latest.seq);
      this.lastHash = latest.hash;
      this.lastRows = JSON.parse(latest.rows_json) as FinalsRow[];
    }
  }

  /** 检查并在内容变化时追加记录一帧；出错、过期或内容未变化时零 SQLite 写入。 */
  async record(lb: FinalsLeaderboard, at = lb.at || Date.now()): Promise<RecordFinalsResult> {
    this.lastCheckedAt = at;
    if (lb.error != null || lb.stale) {
      return { recorded: false, seq: this.lastSeq, changedTeams: 0, hash: '' };
    }
    const hash = await finalsSnapshotHash(lb.published, lb.rows);
    // await 之后同步检查并立刻写入，防止并发请求重复落库同一帧
    if (hash === this.lastHash) {
      return { recorded: false, seq: this.lastSeq, changedTeams: 0, hash };
    }

    const changedTeams =
      this.lastRows.length === 0
        ? lb.rows.length
        : lb.rows.length === 0
          ? this.lastRows.length
          : diffFinalsTeams(buildFinalsTeams(this.lastRows), buildFinalsTeams(lb.rows), at).length;
    const top3Json = JSON.stringify(buildTop3(lb.rows));
    const rowsJson = JSON.stringify(lb.rows);

    this.sql.exec(
      `INSERT INTO finals_frames (at, hash, published, team_count, changed_teams, top3_json, rows_json)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
      at,
      hash,
      lb.published ? 1 : 0,
      lb.rows.length,
      changedTeams,
      top3Json,
      rowsJson,
    );
    const inserted = this.sql.exec<{ seq: number }>('SELECT last_insert_rowid() AS seq')[0];
    const seq = Number(inserted?.seq ?? this.lastSeq + 1);

    this.lastHash = hash;
    this.lastSeq = seq;
    this.lastRows = lb.rows;
    return { recorded: true, seq, changedTeams, hash };
  }

  summary(campId: number): FinalsHistorySummary {
    const row = this.sql.exec<SummaryQueryRow>(
      `SELECT
        COUNT(*) AS cnt,
        MIN(at) AS first_at,
        MAX(at) AS last_at,
        MAX(seq) AS last_seq,
        COALESCE(SUM(LENGTH(rows_json) + LENGTH(top3_json) + LENGTH(hash) + 48), 0) AS approx_bytes
      FROM finals_frames`,
    )[0];
    return {
      campId,
      totalFrames: Number(row?.cnt ?? 0),
      firstAt: row?.first_at == null ? null : Number(row.first_at),
      lastAt: row?.last_at == null ? null : Number(row.last_at),
      lastSeq: row?.last_seq == null ? 0 : Number(row.last_seq),
      lastCheckedAt: this.lastCheckedAt,
      approxBytes: Number(row?.approx_bytes ?? 0),
    };
  }

  list(
    campId: number,
    opts?: { after?: number; limit?: number; includeRows?: boolean },
  ): FinalsHistoryResponse {
    const includeRows = Boolean(opts?.includeRows);
    const after = Math.max(0, Math.floor(opts?.after ?? 0));
    const defaultLimit = includeRows ? 50 : 100;
    const limit = Math.max(1, Math.min(500, Math.floor(opts?.limit ?? defaultLimit)));

    const sum = this.summary(campId);
    const rawRows = includeRows
      ? this.sql.exec<FrameFullRow>(
          `SELECT seq, at, hash, published, team_count, changed_teams, top3_json, rows_json
           FROM finals_frames WHERE seq > ?1 ORDER BY seq ASC LIMIT ?2`,
          after,
          limit + 1,
        )
      : this.sql.exec<FrameMetaRow>(
          `SELECT seq, at, hash, published, team_count, changed_teams, top3_json
           FROM finals_frames WHERE seq > ?1 ORDER BY seq ASC LIMIT ?2`,
          after,
          limit + 1,
        );

    const hasMore = rawRows.length > limit;
    const page = hasMore ? rawRows.slice(0, limit) : rawRows;
    const frames: (FinalsHistoryFrame | FinalsHistoryFrameMeta)[] = page.map((r) => {
      const meta = parseMetaRow(r);
      return includeRows ? { ...meta, rows: JSON.parse((r as FrameFullRow).rows_json) as FinalsRow[] } : meta;
    });
    const nextAfter = hasMore && frames.length ? frames[frames.length - 1]!.seq : null;

    return {
      ...sum,
      frames,
      hasMore,
      nextAfter,
    };
  }

  /** 直接拼接已存紧凑 JSON 输出 NDJSON，避免重复 JSON 解析与序列化，节省 Worker CPU。 */
  exportJsonl(opts?: { after?: number; limit?: number }): string {
    const after = Math.max(0, Math.floor(opts?.after ?? 0));
    const limit = Math.max(1, Math.min(5000, Math.floor(opts?.limit ?? 2000)));
    const rows = this.sql.exec<FrameFullRow>(
      `SELECT seq, at, hash, published, team_count, changed_teams, top3_json, rows_json
       FROM finals_frames WHERE seq > ?1 ORDER BY seq ASC LIMIT ?2`,
      after,
      limit,
    );
    if (!rows.length) return '';
    return (
      rows
        .map(
          (r) =>
            `{"seq":${Number(r.seq)},"at":${Number(r.at)},"iso":${JSON.stringify(new Date(Number(r.at)).toISOString())},"hash":${JSON.stringify(r.hash)},"published":${r.published ? 'true' : 'false'},"teamCount":${Number(r.team_count)},"changedTeams":${Number(r.changed_teams)},"top3":${r.top3_json},"rows":${r.rows_json}}`,
        )
        .join('\n') + '\n'
    );
  }
}
