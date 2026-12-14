import oceanbaseDark from '../assets/sponsors/oceanbase-dark.svg';
import oceanbase from '../assets/sponsors/oceanbase.svg';
import powercontextDark from '../assets/sponsors/powercontext-dark.png';
import powercontext from '../assets/sponsors/powercontext.png';
import boardIcon from '../icon.svg';

interface BrandItem {
  name: string;
  tag: string;
  href: string;
  light: string;
  dark: string;
  ratio: number;
}

const BRANDS: BrandItem[] = [
  {
    name: 'OceanBase',
    tag: '分布式 · AI 数据库',
    href: 'https://www.oceanbase.com/',
    light: oceanbase,
    dark: oceanbaseDark,
    ratio: 500 / 81.76,
  },
  {
    name: 'PowerContext',
    tag: 'Agent 记忆',
    href: 'https://github.com/oceanbase/powercontext',
    light: powercontext,
    dark: powercontextDark,
    ratio: 1696 / 240,
  },
];

/** 赛后归档静默页：无任何网络请求与后台同步，仅保留「下次大赛再见」致谢与 OceanBase / PowerContext 标识。 */
export function FarewellPage() {
  return (
    <div className="relative flex min-h-dvh flex-col items-center justify-center px-4 py-10">
      <div
        aria-hidden
        className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top,rgba(31,111,255,0.08),transparent_55%)] dark:bg-[radial-gradient(ellipse_at_top,rgba(59,130,246,0.12),transparent_55%)]"
      />

      <main className="card relative w-full max-w-2xl overflow-hidden px-6 py-10 text-center sm:px-12 sm:py-14">
        <div
          aria-hidden
          className="absolute inset-x-0 top-0 h-1.5 bg-gradient-to-r from-brand-600 via-brand-400 to-emerald-500"
        />

        <img
          src={boardIcon}
          alt="OceanBase 榜单看板图标"
          width={56}
          height={56}
          className="mx-auto size-14 rounded-xl shadow-xs"
        />

        <div className="mt-5 inline-flex items-center rounded-full border border-brand-200 bg-brand-50 px-3.5 py-1 text-xs font-semibold tracking-wide text-brand-700 dark:border-brand-500/30 dark:bg-brand-500/10 dark:text-brand-300">
          2026 OceanBase 数据库大赛 · 圆满落幕
        </div>

        <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-slate-900 sm:text-4xl dark:text-white">
          下次大赛再见
        </h1>

        <p className="mx-auto mt-3.5 max-w-lg text-sm leading-relaxed text-slate-600 sm:text-[15px] dark:text-slate-300">
          2026 OceanBase 数据库大赛线上榜单与实时同步服务已正式停止。感谢 46
          天来每一位并肩冲刺、刷榜守候的参赛者，我们下一届赛场再会！
        </p>

        <div className="my-8 border-t border-slate-200/80 dark:border-slate-800" />

        <section aria-label="支持品牌">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {BRANDS.map((b) => (
              <a
                key={b.name}
                href={b.href}
                target="_blank"
                rel="noreferrer"
                className="group flex flex-col items-center justify-center rounded-xl border border-slate-200/90 bg-slate-50/70 px-5 py-5 transition-colors hover:border-brand-300 hover:bg-brand-50/40 dark:border-slate-800 dark:bg-slate-800/40 dark:hover:border-brand-500/40 dark:hover:bg-slate-800/80"
              >
                <picture>
                  <source srcSet={b.dark} media="(prefers-color-scheme: dark)" />
                  <img
                    src={b.light}
                    alt={b.name}
                    height={28}
                    width={Math.round(28 * b.ratio)}
                    className="block h-7 w-auto object-contain"
                  />
                </picture>
                <span className="mt-2.5 text-xs font-medium text-slate-500 group-hover:text-brand-600 dark:text-slate-400 dark:group-hover:text-brand-400">
                  {b.tag} ↗
                </span>
              </a>
            ))}
          </div>
        </section>

        <footer className="mt-8 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-slate-400 dark:text-slate-500">
          <span>OceanBase Live Board · 2026</span>
          <span aria-hidden>·</span>
          <a
            href="https://github.com/zzstar101/oceanbase-live-board"
            target="_blank"
            rel="noreferrer"
            className="hover:text-slate-600 hover:underline dark:hover:text-slate-300"
          >
            GitHub
          </a>
        </footer>
      </main>
    </div>
  );
}
