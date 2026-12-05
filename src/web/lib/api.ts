import type { PlayoffSort } from '../../shared/playoff.ts';
import type { FinalsBoardKey, FinalsPayload, HitEvent, PlayoffBoardKey, PlayoffInfo, PlayoffLeaderboard, Snapshot, StatsSummary } from '../../shared/types.ts';
import { API_BASE, IS_LOCAL, MODE, STATIC_FINALS_URL, STATIC_SNAPSHOT_URL } from './config.ts';

export type SnapshotSource = 'live' | 'push' | 'static';

export interface SnapshotResult {
  snap: Snapshot;
  source: SnapshotSource;
  /** 浏览器拿到这份数据的时刻 */
  receivedAt: number;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function getJson<T>(url: string, init?: RequestInit, timeoutMs = 25_000): Promise<T> {
  const res = await fetch(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body?.error) msg = body.error;
    } catch {
      /* 非 JSON */
    }
    throw new HttpError(res.status, msg);
  }
  return (await res.json()) as T;
}

/**
 * 拉整站快照。Pages 模式：先打 Worker 实时接口，失败回退到构建时的静态快照。
 */
export async function fetchSnapshot(force = false): Promise<SnapshotResult> {
  const url = `${API_BASE}/api/snapshot${force ? '?force=1' : ''}`;
  try {
    const snap = await getJson<Snapshot>(url, { cache: 'no-store' }, MODE === 'pages' ? 12_000 : 25_000);
    return { snap, source: 'live', receivedAt: Date.now() };
  } catch (err) {
    if (MODE !== 'pages') throw err;
    const snap = await getJson<Snapshot>(`${STATIC_SNAPSHOT_URL}?t=${Date.now()}`, { cache: 'no-store' });
    return { snap, source: 'static', receivedAt: Date.now() };
  }
}

export function csvUrl(boardId: string, province: string) {
  const u = new URLSearchParams({ board: boardId });
  if (province) u.set('province', province);
  return `${API_BASE}/api/export.csv?${u}`;
}

/** 加赛合并 CSV：服务端拉完整分页、补齐学校/省份后导出；sort 决定行顺序。 */
export function playoffCsvUrl(sort: PlayoffSort, province: string) {
  const u = new URLSearchParams({ sort });
  if (province) u.set('province', province);
  return `${API_BASE}/api/playoff/export.csv?${u}`;
}

/** 决赛合并 CSV：服务端补齐省份/导师/晋级路径后导出；sort 决定行顺序。 */
export function finalsCsvUrl(sort: FinalsBoardKey, province: string) {
  const u = new URLSearchParams({ sort });
  if (province) u.set('province', province);
  return `${API_BASE}/api/finals/export.csv?${u}`;
}

export const streamUrl = () => {
  const base = API_BASE || location.origin;
  return base.replace(/^http/, 'ws') + '/api/stream';
};

export interface FinalsResult {
  payload: FinalsPayload;
  source: 'live' | 'static';
}

/** 决赛首屏数据（带来源标识）：公开榜单、决赛赛题、学习/黑客松提测配置；Pages 模式失败时回退到静态快照。 */
export async function fetchFinalsResult(force = false): Promise<FinalsResult> {
  const url = `${API_BASE}/api/finals${force ? '?force=1' : ''}`;
  try {
    const payload = await getJson<FinalsPayload>(url, { cache: 'no-store' }, MODE === 'pages' ? 12_000 : 25_000);
    return { payload, source: 'live' };
  } catch (err) {
    if (MODE !== 'pages' || !STATIC_FINALS_URL) throw err;
    const payload = await getJson<FinalsPayload>(`${STATIC_FINALS_URL}?t=${Date.now()}`, { cache: 'no-store' });
    return { payload, source: 'static' };
  }
}

/** 决赛首屏数据：公开榜单、决赛赛题、学习部分配置；Pages 模式失败时回退到静态快照。 */
export async function fetchFinalsPayload(force = false): Promise<FinalsPayload> {
  return (await fetchFinalsResult(force)).payload;
}

/** 加赛首屏信息：入口、提测配置、题目介绍 */
export function fetchPlayoffInfo(force = false) {
  return getJson<PlayoffInfo>(`${API_BASE}/api/playoff${force ? '?force=1' : ''}`, { cache: 'no-store' });
}

/** 加赛榜（combined | performance | prompt）；questionId 省略时由服务端从入口取。 */
export function fetchPlayoffBoard(board: PlayoffBoardKey, questionId?: number, pageNo = 1, pageSize = 100) {
  const q = new URLSearchParams({ board, pageNo: String(pageNo), pageSize: String(pageSize) });
  if (questionId) q.set('questionId', String(questionId));
  return getJson<PlayoffLeaderboard>(`${API_BASE}/api/playoff/leaderboard?${q}`, { cache: 'no-store' });
}

export function fetchStats(key: string, days: number) {
  return getJson<StatsSummary>(`${API_BASE}/api/stats?days=${days}`, {
    headers: { Authorization: `Bearer ${key}` },
    cache: 'no-store',
  });
}

/** 匿名访问打点（本机访问不记）；sendBeacon 不阻塞页面、关页也能发出 */
export function hit(evt: HitEvent) {
  if (IS_LOCAL) return;
  try {
    const body = JSON.stringify(evt);
    const url = `${API_BASE}/api/hit`;
    if (!navigator.sendBeacon?.(url, new Blob([body], { type: 'text/plain' }))) {
      void fetch(url, { method: 'POST', body, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {});
    }
  } catch {
    /* 打点失败无所谓 */
  }
}
