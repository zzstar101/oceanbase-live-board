// Cloudflare Worker：静态资源（dist/client，SPA）+ 同源 API（Hono）+ 推送中枢 / 访问统计（Durable Objects）
//
// 为什么需要这一层：浏览器带 Origin 直接打 openwebapi.oceanbase.com 会被网关 403，
// 所以由 Worker 在边缘抓取，页面只请求同源 /api/*。
// 缓存三层：isolate 内 TTL（upstream.ts）+ 边缘 Cache API（默认 12 秒新鲜 / 5 分钟内先回旧数据后台刷新）
//          + BoardHub 里最近一次推送的快照（有浏览器在线时每 15 秒刷新）。
// 加赛榜额外用 30 秒边缘缓存 + 30 秒 isolate 缓存，页面也改成 30 秒轮询，避免开赛后打爆额度。
import { DurableObject } from 'cloudflare:workers';
import { Hono, type MiddlewareHandler } from 'hono';
import type { HitContext } from '../server/visits.ts';
import { VisitStats, type KV } from '../server/visits.ts';
import { createApi, isForce } from '../server/app.ts';
import { fetchFinalsLeaderboard } from '../server/finals.ts';
import {
  FINALS_HISTORY_STOP_AT,
  FinalsHistoryStore,
  finalsSnapshotHash,
  shouldRunFinalsCron,
  type HistorySql,
  type RecordFinalsResult,
  type SqlPrimitive,
} from '../server/finals-history.ts';
import { configure, errMsg, getConfig, getSnapshot } from '../server/upstream.ts';
import type {
  FinalsHistoryResponse,
  FinalsHistorySummary,
  FinalsLeaderboard,
  HitEvent,
  OnlineInfo,
  StatsSummary,
} from '../shared/types.ts';

/**
 * 绑定类型由 `bun run types`（wrangler types）按 wrangler.jsonc 生成到 worker-configuration.d.ts；
 * secret 不在配置文件里，这里补上。
 */
export type Env = Cloudflare.Env & {
  /** wrangler secret put STATS_KEY */
  STATS_KEY?: string;
  CACHE_TTL_MS?: string;
};

type HonoEnv = { Bindings: Env };

const TTL_SECONDS = 12;
const STALE_SECONDS = 300;
/** 快照结构/过滤规则变化时递增，避免旧边缘缓存继续下发过期榜单 */
const CACHE_VERSION = '3';
const PUSH_INTERVAL_MS = 15_000;
/** 推送中枢的快照超过这个年龄就不再直接用（旧实现没检查：没人在线时 alarm 停了，/api/snapshot 会返回几天前的数据） */
const HUB_MAX_AGE_MS = PUSH_INTERVAL_MS * 3;

async function gzip(text: string): Promise<ArrayBuffer> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

const hubOf = (env: Env) => env.BOARD_HUB.get(env.BOARD_HUB.idFromName(`camp${getConfig().campId}`));
const statsOf = (env: Env) => env.BOARD_STATS.get(env.BOARD_STATS.idFromName(`camp${getConfig().campId}`));
const historyOf = (env: Env) => env.FINALS_HISTORY.get(env.FINALS_HISTORY.idFromName(`camp${getConfig().campId}`));
const lastIsolateRecordedHash = new Map<number, string>();

async function maybeRecordFinals(env: Env, lb: FinalsLeaderboard): Promise<void> {
  if (Date.now() >= FINALS_HISTORY_STOP_AT || lb.error != null || lb.stale) return;
  const hash = await finalsSnapshotHash(lb.published, lb.rows);
  if (lastIsolateRecordedHash.get(lb.campId) === hash) return;
  await historyOf(env).record(lb);
  lastIsolateRecordedHash.set(lb.campId, hash);
}

// ================================================================== 推送中枢
// 有浏览器连着时，每 15 秒抓一次上游并推给所有连接；没人连就停。
// 用 WebSocket Hibernation API：空闲时 DO 可以休眠，不按连接时长计费。
export class BoardHub extends DurableObject<Env> {
  /** 最近一次快照（gzip 后的 JSON），同时持久化在 storage 里，休眠唤醒后可恢复 */
  private gz: ArrayBuffer | null = null;
  private at = 0;
  private lastPush: number | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    configure({ campId: env.CAMP_ID, ttlMs: env.CACHE_TTL_MS });
    // SQLite 后端 DO 的同步 KV（ctx.storage.kv）：构造时直接读，不再需要 blockConcurrencyWhile
    const kv = ctx.storage.kv;
    this.gz = kv.get<ArrayBuffer>('gz') ?? null;
    this.at = kv.get<number>('at') ?? 0;
    this.lastPush = kv.get<number>('lastPush') ?? null;
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return Response.json({ error: 'expected websocket' }, { status: 426 });
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    // 只把「新鲜」的快照立刻发给新连接：没人在线时 alarm 会停，存着的快照可能是几小时前的，
    // 发过去会让页面倒退到旧数据（前端也会丢弃比当前更旧的推送，双保险）
    const fresh = this.gz && Date.now() - this.at < HUB_MAX_AGE_MS;
    if (fresh) server.send(this.gz!);
    await this.arm(fresh && Date.now() - this.at < PUSH_INTERVAL_MS ? PUSH_INTERVAL_MS : 300);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** RPC：最近快照（gzip JSON）及其生成时刻 */
  async latest(): Promise<{ gz: ArrayBuffer; at: number } | null> {
    return this.gz ? { gz: this.gz, at: this.at } : null;
  }

  /** RPC：在线连接数 */
  async online(): Promise<OnlineInfo> {
    return { sockets: this.ctx.getWebSockets().length, lastPush: this.lastPush, intervalMs: PUSH_INTERVAL_MS };
  }

  private async arm(delay: number) {
    const cur = await this.ctx.storage.getAlarm();
    if (cur == null) await this.ctx.storage.setAlarm(Date.now() + delay);
  }

  override async alarm() {
    const sockets = this.ctx.getWebSockets();
    if (sockets.length === 0) return; // 没人连就不轮询，省 CPU / 上游请求
    try {
      const snap = await getSnapshot({ force: true });
      const text = JSON.stringify({ ...snap, push: { intervalMs: PUSH_INTERVAL_MS, clients: sockets.length } });
      this.gz = await gzip(text);
      this.at = Date.parse(snap.generatedAt);
      this.lastPush = Date.now();
      const kv = this.ctx.storage.kv;
      kv.put('gz', this.gz);
      kv.put('at', this.at);
      kv.put('lastPush', this.lastPush);
      for (const ws of sockets) {
        try {
          ws.send(this.gz);
        } catch {
          /* 单连接失败忽略，close 事件会清理 */
        }
      }
    } catch (err) {
      console.warn('[hub] upstream failed:', errMsg(err)); // 连着的浏览器继续看上一版
    }
    if (this.ctx.getWebSockets().length > 0) await this.ctx.storage.setAlarm(Date.now() + PUSH_INTERVAL_MS);
  }

  override async webSocketMessage() {
    /* 单向推送 */
  }

  override async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 ? 1000 : code, 'bye');
    } catch {
      /* 已关闭 */
    }
  }
}

// ================================================================== 访问统计
export class BoardStats extends DurableObject<Env> {
  private visits: VisitStats;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // 同步 KV 包一层 Promise，与 Bun 端（bun:sqlite）共用 VisitStats
    const kv: KV = {
      get: async <T>(k: string) => ctx.storage.kv.get<T>(k),
      put: async (k, v) => ctx.storage.kv.put(k, v),
    };
    this.visits = new VisitStats(kv);
  }

  async hit(evt: HitEvent, hc: HitContext): Promise<void> {
    await this.visits.hit(evt, hc);
  }

  async summary(days: number, online: number): Promise<StatsSummary> {
    return this.visits.summary(days, online);
  }
}

// ================================================================== 决赛变动历史
export class FinalsHistory extends DurableObject<Env> {
  private store: FinalsHistoryStore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const sql: HistorySql = {
      exec: <T extends Record<string, SqlPrimitive>>(query: string, ...bindings: unknown[]) =>
        ctx.storage.sql.exec<T>(query, ...bindings).toArray(),
    };
    this.store = new FinalsHistoryStore(sql);
  }

  async record(lb: FinalsLeaderboard): Promise<RecordFinalsResult> {
    return this.store.record(lb);
  }

  async summary(campId: number): Promise<FinalsHistorySummary> {
    return this.store.summary(campId);
  }

  async list(
    campId: number,
    opts?: { after?: number; limit?: number; includeRows?: boolean },
  ): Promise<FinalsHistoryResponse> {
    return this.store.list(campId, opts);
  }

  async exportJsonl(opts?: { after?: number; limit?: number }): Promise<string> {
    return this.store.exportJsonl(opts);
  }
}

// ================================================================== 边缘缓存（stale-while-revalidate）
// 上游一次抓全量要 3~11 秒，直接等会以为页面卡死：过期 5 分钟内先给旧数据、后台再刷。
const edgeCache =
  (ttlSeconds = TTL_SECONDS, staleSeconds = STALE_SECONDS): MiddlewareHandler<HonoEnv> =>
  async (c, next) => {
    if (c.req.method !== 'GET') return next();
    const u = new URL(c.req.url);
    // 老版本 BoardHub 可能还在推送「加赛题混进普通赛道」的快照；REST 快照先绕过它，
    // 同时用版本号隔离旧边缘缓存，避免部署后仍看到 q600081 空榜。
    u.searchParams.delete('force');
    u.searchParams.delete('refresh');
    u.searchParams.set('_v', CACHE_VERSION);
    u.searchParams.sort();
    const key = new Request(u.toString(), { method: 'GET' });
    const cache = caches.default;

    if (!isForce(c)) {
      const hit = await cache.match(key);
      if (hit) {
        const age = Math.round((Date.now() - Number(hit.headers.get('x-data-at') || 0)) / 1000);
        if (age < staleSeconds) {
          if (age >= ttlSeconds) {
            const refreshUrl = new URL(u);
            refreshUrl.searchParams.set('force', '1');
            c.executionCtx.waitUntil(
              Promise.resolve(app.fetch(new Request(refreshUrl, { headers: c.req.raw.headers }), c.env, c.executionCtx))
                .then(() => undefined, () => undefined),
            );
          }
          const res = new Response(hit.body, hit);
          res.headers.set('X-Cache', age < ttlSeconds ? 'HIT' : 'STALE');
          res.headers.set('X-Data-Age', String(age));
          res.headers.set('Cache-Control', 'no-store');
          res.headers.delete('x-data-at');
          return res;
        }
      }
    }

    await next();
    if (c.res.status === 200) {
      const copy = new Response(c.res.clone().body, c.res);
      copy.headers.set('x-data-at', String(Date.now()));
      copy.headers.set('Cache-Control', `public, max-age=${staleSeconds}`);
      c.executionCtx.waitUntil(cache.put(key, copy));
      c.res.headers.set('X-Cache', isForce(c) ? 'BYPASS' : 'MISS');
    }
};

// ================================================================== 路由
const api = createApi<HonoEnv>({
  runtime: 'cloudflare-worker',
  pushIntervalMs: PUSH_INTERVAL_MS,
  online: (c) => hubOf(c.env).online(),
  finalsHistory: (c) => {
    const stub = historyOf(c.env);
    return {
      summary: (campId) => stub.summary(campId),
      list: (campId, o) => stub.list(campId, o),
      exportJsonl: (o) => stub.exportJsonl(o),
    };
  },
  onFinalsLeaderboard: (c, lb) => {
    c.executionCtx.waitUntil(
      maybeRecordFinals(c.env, lb).catch((err) => console.warn('[history] record failed:', errMsg(err))),
    );
  },
  stats: (c) => {
    if (!c.env.STATS_KEY) return null;
    const stub = statsOf(c.env);
    const cf = (c.req.raw as Request & { cf?: { country?: string } }).cf;
    return {
      key: c.env.STATS_KEY,
      backend: { hit: (e, h) => stub.hit(e, h), summary: (d, o) => stub.summary(d, o) },
      ctx: {
        ua: c.req.header('user-agent') || '',
        ip: c.req.header('cf-connecting-ip') || '',
        geo: cf?.country || '未知',
      },
    };
  },
});

const app = new Hono<HonoEnv>();

app.use('*', async (c, next) => {
  configure({ campId: c.env.CAMP_ID, ttlMs: c.env.CACHE_TTL_MS });
  await next();
});

app.get('/api/stream', (c) => hubOf(c.env).fetch(c.req.raw));
// 快照直接走边缘缓存 + 新代码抓取；不再信任 BoardHub 里可能由旧代码生成的持久化快照。
// WebSocket 推送仍由 BoardHub 负责（客户端会过滤掉旧的加赛题空榜）。
app.get('/api/snapshot', edgeCache());
app.get('/api/board/:id', edgeCache());
// 加赛榜：30 秒边缘缓存，120 秒内先回旧数据后台刷新；决赛榜：10 秒边缘缓存，30 秒内先回旧数据后台刷新（页面 15 秒轮询）。
app.get('/api/playoff/leaderboard', edgeCache(30, 120));
app.get('/api/playoff', edgeCache(30, 120));
app.get('/api/finals', edgeCache(10, 30));
app.get('/api/finals/history', edgeCache(30, 60));
app.get('/api/finals/history.jsonl', edgeCache(30, 60));
app.route('/', api);

// 其余请求交给静态资源（wrangler assets；SPA 路由由 not_found_handling 回 index.html）
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: (request, env, ctx) => app.fetch(request, env, ctx),
  async scheduled(controller, env, ctx) {
    configure({ campId: env.CAMP_ID, ttlMs: env.CACHE_TTL_MS });
    if (!shouldRunFinalsCron(controller.scheduledTime)) return;
    ctx.waitUntil(
      (async () => {
        try {
          const lb = await fetchFinalsLeaderboard(getConfig().campId);
          await maybeRecordFinals(env, lb);
        } catch (err) {
          console.warn('[cron] finals history poll failed:', errMsg(err));
        }
      })(),
    );
  },
} satisfies ExportedHandler<Env>;
