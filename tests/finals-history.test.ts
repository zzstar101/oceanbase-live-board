import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { afterEach, describe, expect, test } from 'bun:test';
import { createApi } from '../src/server/app.ts';
import {
  FinalsHistoryStore,
  canonicalFinalsPayload,
  shouldRunFinalsCron,
  type HistorySql,
  type SqlPrimitive,
} from '../src/server/finals-history.ts';
import { clearCache, setFetch } from '../src/server/upstream.ts';
import type { FinalsHistoryFrame, FinalsLeaderboard, FinalsRow } from '../src/shared/types.ts';

function makeSqliteHistory(): { db: Database; store: FinalsHistoryStore } {
  const db = new Database(':memory:');
  const sql: HistorySql = {
    exec<T extends Record<string, SqlPrimitive>>(query: string, ...bindings: unknown[]): T[] {
      return db.query(query).all(...(bindings as SQLQueryBindings[])) as T[];
    },
  };
  return { db, store: new FinalsHistoryStore(sql) };
}

function makeRow(p: Partial<FinalsRow> & { groupId: number; rank: number }): FinalsRow {
  return {
    groupName: `队伍${p.groupId}`,
    schoolNames: ['浙江大学'],
    totalScore: 50,
    learningScore: 0,
    hackathonScore: 50,
    performanceRaw: '70.5',
    performanceScore: 70.5,
    promptRaw: '10',
    promptScore: 10,
    ...p,
  };
}

function makeLb(rows: FinalsRow[], extra: Partial<FinalsLeaderboard> = {}): FinalsLeaderboard {
  return {
    campId: 21,
    published: true,
    rows,
    error: null,
    stale: false,
    at: 1_796_470_000_000,
    ...extra,
  };
}

afterEach(() => {
  clearCache();
});

describe('FinalsHistoryStore SQLite recording & export', () => {
  test('records initial frame, deduplicates identical snapshots, records diffs, and rejects stale/error', async () => {
    const { db, store } = makeSqliteHistory();
    try {
      const r1 = makeRow({ groupId: 101, rank: 1, totalScore: 72, hackathonScore: 72, performanceRaw: '71', promptRaw: '36' });
      const r2 = makeRow({ groupId: 102, rank: 2, totalScore: 60, hackathonScore: 60, performanceRaw: '70', promptRaw: '12' });

      const first = await store.record(makeLb([r1, r2], { at: 1_796_470_000_000 }));
      expect(first.recorded).toBe(true);
      expect(first.seq).toBe(1);
      expect(first.changedTeams).toBe(2);

      // Identical content (different fetch timestamp and reversed input order at same rank check): should not insert
      const dup = await store.record(makeLb([r1, r2], { at: 1_796_470_060_000 }));
      expect(dup.recorded).toBe(false);
      expect(dup.seq).toBe(1);

      // Error or stale snapshots must never be stored
      const errRes = await store.record(makeLb([r1], { error: 'upstream 502', at: 1_796_470_090_000 }));
      expect(errRes.recorded).toBe(false);
      const staleRes = await store.record(makeLb([r1], { stale: true, at: 1_796_470_100_000 }));
      expect(staleRes.recorded).toBe(false);

      // Updated score and swapped rank
      const r2Up = makeRow({ groupId: 102, rank: 1, totalScore: 75, hackathonScore: 75, performanceRaw: '73', promptRaw: '20' });
      const r1Down = makeRow({ groupId: 101, rank: 2, totalScore: 72, hackathonScore: 72, performanceRaw: '71', promptRaw: '36' });
      const r3New = makeRow({ groupId: 103, rank: 3, totalScore: 55, hackathonScore: 55, performanceRaw: '69', promptRaw: '8' });
      const second = await store.record(makeLb([r2Up, r1Down, r3New], { at: 1_796_470_120_000 }));
      expect(second.recorded).toBe(true);
      expect(second.seq).toBe(2);
      expect(second.changedTeams).toBe(3);

      const sum = store.summary(21);
      expect(sum.campId).toBe(21);
      expect(sum.totalFrames).toBe(2);
      expect(sum.firstAt).toBe(1_796_470_000_000);
      expect(sum.lastAt).toBe(1_796_470_120_000);
      expect(sum.lastSeq).toBe(2);
      expect(sum.lastCheckedAt).toBe(1_796_470_120_000);
      expect(sum.approxBytes).toBeGreaterThan(0);

      // List meta page 1 & page 2
      const page1 = store.list(21, { after: 0, limit: 1, includeRows: false });
      expect(page1.frames).toHaveLength(1);
      expect('rows' in page1.frames[0]!).toBe(false);
      expect(page1.hasMore).toBe(true);
      expect(page1.nextAfter).toBe(1);

      const page2 = store.list(21, { after: page1.nextAfter!, limit: 5, includeRows: false });
      expect(page2.frames).toHaveLength(1);
      expect(page2.hasMore).toBe(false);
      expect(page2.nextAfter).toBeNull();
      expect(page2.frames[0]!.top3.map((t) => [t.rank, t.groupId, t.name, t.totalScore])).toEqual([
        [1, 102, '队伍102', 75],
        [2, 101, '队伍101', 72],
        [3, 103, '队伍103', 55],
      ]);

      // List full
      const full = store.list(21, { includeRows: true });
      expect(full.frames).toHaveLength(2);
      expect((full.frames[1] as FinalsHistoryFrame).rows).toHaveLength(3);

      // Export NDJSON
      const jsonl = store.exportJsonl();
      const lines = jsonl.trim().split('\n');
      expect(lines).toHaveLength(2);
      const parsed = lines.map((line) => JSON.parse(line) as FinalsHistoryFrame);
      expect(parsed[0]!.seq).toBe(1);
      expect(parsed[0]!.rows).toHaveLength(2);
      expect(parsed[1]!.seq).toBe(2);
      expect(parsed[1]!.iso).toBe(new Date(1_796_470_120_000).toISOString());
      expect(parsed[1]!.rows.map((r) => r.groupId)).toEqual([102, 101, 103]);
    } finally {
      db.close();
    }
  });

  test('canonicalFinalsPayload normalizes ordering by rank and groupId', () => {
    const a = makeRow({ groupId: 2, rank: 1 });
    const b = makeRow({ groupId: 1, rank: 1 });
    expect(canonicalFinalsPayload(true, [a, b])).toBe(canonicalFinalsPayload(true, [b, a]));
  });
});

describe('shouldRunFinalsCron schedule throttling', () => {
  test('keeps 1-min frequency until 2026-12-06 10:00 BJT, then 10m daytime / 2h night, and stops after Tuesday 2026-12-08', () => {
    // Tonight high-frequency window before 2026-12-06 10:00 BJT
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T03:35:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T09:59:00+08:00'))).toBe(true);

    // Daytime 10:00 ~ 21:50 BJT: every 10 minutes
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T10:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T10:10:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T21:50:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T10:05:00+08:00'))).toBe(false);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T15:13:00+08:00'))).toBe(false);

    // Night / off-peak 22:00 ~ 08:00 BJT: every 2 hours on the hour
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T22:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T00:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T02:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T04:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T06:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T08:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T22:10:00+08:00'))).toBe(false);
    expect(shouldRunFinalsCron(Date.parse('2026-12-06T23:00:00+08:00'))).toBe(false);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T01:00:00+08:00'))).toBe(false);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T03:30:00+08:00'))).toBe(false);
    expect(shouldRunFinalsCron(Date.parse('2026-12-07T09:00:00+08:00'))).toBe(false);

    // Runs through Tuesday 2026-12-08, stops starting Wednesday 2026-12-09 00:00 BJT
    expect(shouldRunFinalsCron(Date.parse('2026-12-08T22:00:00+08:00'))).toBe(true);
    expect(shouldRunFinalsCron(Date.parse('2026-12-09T00:00:00+08:00'))).toBe(false);
    expect(shouldRunFinalsCron(Date.parse('2026-12-09T10:00:00+08:00'))).toBe(false);
  });
});

describe('Hono /api/finals/history and /api/finals/history.jsonl routes', () => {
  test('returns 503 when unconfigured, records via /api/finals hook, and serves meta/full/jsonl when configured', async () => {
    const unconfigured = createApi({ runtime: 'bun', pushIntervalMs: null });
    expect((await unconfigured.request('/api/finals/history')).status).toBe(503);
    expect((await unconfigured.request('/api/finals/history.jsonl')).status).toBe(503);

    const { db, store } = makeSqliteHistory();
    try {
      setFetch(async (input) => {
        const url = new URL(String(input instanceof Request ? input.url : input));
        const ok = (data: unknown) => Response.json({ code: 200, data });
        if (url.pathname.endsWith('finals/publicLeaderboard')) {
          return ok({
            campId: 21,
            published: true,
            rows: [
              {
                rank: 1,
                groupId: 777,
                groupName: '录像测试队',
                schoolNames: ['复旦大学'],
                totalScore: 80,
                learningScore: 40,
                hackathonScore: 40,
                performanceRaw: '73',
                promptRaw: null,
              },
            ],
          });
        }
        if (url.pathname.endsWith('webQueryTestPlatformQuestionList')) return ok({ list: [] });
        if (url.pathname.endsWith('queryTestPlatformCampDetail')) return ok({ id: 21, preCompetitionIds: '', finalCompetitionIds: '' });
        return new Response('not found', { status: 404 });
      });

      const recorded: Promise<unknown>[] = [];
      const app = createApi({
        runtime: 'bun',
        pushIntervalMs: null,
        finalsHistory: () => ({
          summary: async (campId) => store.summary(campId),
          list: async (campId, opts) => store.list(campId, opts),
          exportJsonl: async (opts) => store.exportJsonl(opts),
        }),
        onFinalsLeaderboard: (_c, lb) => {
          recorded.push(store.record(lb));
        },
      });

      const finRes = await app.request('/api/finals');
      expect(finRes.status).toBe(200);
      await Promise.all(recorded);

      expect((await app.request('/api/finals/history?fields=invalid')).status).toBe(400);

      const metaRes = await app.request('/api/finals/history?fields=meta');
      expect(metaRes.status).toBe(200);
      const meta = await metaRes.json();
      expect(meta.totalFrames).toBe(1);
      expect('rows' in meta.frames[0]).toBe(false);

      const fullRes = await app.request('/api/finals/history?fields=full');
      expect(fullRes.status).toBe(200);
      const full = await fullRes.json();
      expect(full.frames[0].rows[0].groupId).toBe(777);

      const jsonlRes = await app.request('/api/finals/history.jsonl');
      expect(jsonlRes.status).toBe(200);
      expect(jsonlRes.headers.get('content-type')).toContain('application/x-ndjson');
      expect(jsonlRes.headers.get('content-disposition')).toContain('oceanbase-finals-history-camp21.jsonl');
      const line = JSON.parse((await jsonlRes.text()).trim()) as FinalsHistoryFrame;
      expect(line.seq).toBe(1);
      expect(line.rows[0]?.groupName).toBe('录像测试队');
    } finally {
      db.close();
    }
  });
});
