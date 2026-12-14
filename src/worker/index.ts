// Cloudflare Worker（赛后归档模式）：静态资源直接由边缘提供，/api/* 与 /mcp 返回 410 Gone，
// 移除定时 Cron 抓取；保留休眠态 Durable Object 类以无损留存已归档的 SQLite 历史数据。
import { DurableObject } from 'cloudflare:workers';

export type Env = Cloudflare.Env & {
  STATS_KEY?: string;
  CACHE_TTL_MS?: string;
};

const ARCHIVED_BODY = JSON.stringify({
  ok: false,
  status: 'archived',
  message: '2026 OceanBase 数据库大赛已圆满落幕，实时接口已停止服务，下次大赛再见。',
});

function archivedResponse(): Response {
  return new Response(ARCHIVED_BODY, {
    status: 410,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

function isArchivedEndpoint(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/') || pathname === '/mcp' || pathname.startsWith('/mcp/');
}

/** 休眠态推送中枢：拒绝新连接并在剩余闹钟触发时关闭残留 WebSocket 与闹钟，不再请求上游。 */
export class BoardHub extends DurableObject<Env> {
  override async fetch(): Promise<Response> {
    return archivedResponse();
  }

  override async alarm(): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, 'archived');
      } catch {
        /* 已关闭 */
      }
    }
    await this.ctx.storage.deleteAlarm();
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 ? 1000 : code, 'bye');
    } catch {
      /* 已关闭 */
    }
  }
}

/** 休眠态访问统计 DO（保留 46 天已持久化 SQLite 数据，零主动调用）。 */
export class BoardStats extends DurableObject<Env> {}

/** 休眠态决赛历史录制 DO（保留 306 帧已持久化 SQLite 数据，零主动调用）。 */
export class FinalsHistory extends DurableObject<Env> {}

export default {
  fetch(request, env): Promise<Response> | Response {
    const { pathname } = new URL(request.url);
    if (isArchivedEndpoint(pathname)) return archivedResponse();
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
