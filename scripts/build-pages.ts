// GitHub Pages 静态构建（赛后归档模式）：不再请求上游榜单 API，仅构建静态告别页。
//   bun scripts/build-pages.ts   → dist/pages
import { cp, mkdir, rm } from 'node:fs/promises';
import { buildClient } from './build.ts';
import { renderPagesHtml } from './pages-html.ts';

const OUT = 'dist/pages';
const LIVE_ORIGIN = process.env.LIVE_ORIGIN ?? 'https://board.nerv-base.com';

await buildClient('dist/client');
await rm(OUT, { recursive: true, force: true });
await cp('dist/client', OUT, { recursive: true });

const htmlPath = `${OUT}/index.html`;
const html = await Bun.file(htmlPath).text();
const patched = renderPagesHtml(html, LIVE_ORIGIN);
await Bun.write(htmlPath, patched);

// 为曾经的直接子路径保留真实 200 入口，统一指向静态告别页。
for (const sub of ['mcp', 'preliminary', 'playoff', 'final']) {
  await mkdir(`${OUT}/${sub}`, { recursive: true });
  await Bun.write(`${OUT}/${sub}/index.html`, renderPagesHtml(html, LIVE_ORIGIN, 1));
}
await Bun.write(`${OUT}/404.html`, patched);
await Bun.write(`${OUT}/.nojekyll`, '');

console.log(`✔ static farewell pages built → ${OUT}`);
