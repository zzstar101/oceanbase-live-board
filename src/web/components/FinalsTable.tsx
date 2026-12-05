import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_basic,
  tableFeatures,
  useTable,
  type SortFn,
} from '@tanstack/react-table';
import { useMemo } from 'react';
import {
  compareDecimalAsc,
  finalsTabRank,
  finalsTeamToRow,
  type FinalsChange,
  type FinalsTeamRow,
} from '../../shared/finals.ts';
import { fmtScore } from '../../shared/format.ts';
import { provinceShort } from '../../shared/province.ts';
import type { FinalsBoardKey } from '../../shared/types.ts';
import { useStars, toggleStar } from '../lib/stars.ts';
import { cx, Empty, RankBadge, RankDelta, ScoreDelta, StarButton } from './ui.tsx';

const collator = new Intl.Collator('zh-CN', { numeric: true });
const sortZh: SortFn<any, FinalsTeamRow> = (a, b, id) => {
  const x = String(a.getValue(id) ?? '');
  const y = String(b.getValue(id) ?? '');
  return !x || !y ? Number(!x) - Number(!y) : collator.compare(x, y);
};
const sortDecimal: SortFn<any, FinalsTeamRow> = (a, b, id) => {
  const x = a.getValue(id) as string | undefined;
  const y = b.getValue(id) as string | undefined;
  if (!x && !y) return 0;
  if (!x) return 1;
  if (!y) return -1;
  return compareDecimalAsc(x, y);
};

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { basic: sortFn_basic, zh: sortZh, decimal: sortDecimal },
  columnMeta: {} as { className?: string },
});

const col = createColumnHelper<typeof features, FinalsTeamRow>();
const undef = <T,>(v: T | null | undefined) => (v == null ? undefined : v);

function Hl({ text, words }: { text: string; words: string[] }) {
  if (!text) return <span className="text-slate-300 dark:text-slate-600">—</span>;
  if (!words.length) return <>{text}</>;
  const lower = text.toLowerCase();
  const marks: [number, number][] = [];
  for (const w of words) {
    let i = lower.indexOf(w);
    while (i >= 0) {
      marks.push([i, i + w.length]);
      i = lower.indexOf(w, i + w.length);
    }
  }
  if (!marks.length) return <>{text}</>;
  marks.sort((a, b) => a[0] - b[0]);
  const out: React.ReactNode[] = [];
  let pos = 0;
  for (const [s, e] of marks) {
    if (e <= pos) continue;
    const from = Math.max(s, pos);
    if (from > pos) out.push(text.slice(pos, from));
    out.push(
      <mark key={from} className="rounded-sm bg-amber-200/70 px-px text-inherit dark:bg-amber-400/30">
        {text.slice(from, e)}
      </mark>,
    );
    pos = e;
  }
  out.push(text.slice(pos));
  return <>{out}</>;
}

function localFinalsRanks(rows: FinalsTeamRow[], sort: FinalsBoardKey): Map<FinalsTeamRow, number> {
  const m = new Map<FinalsTeamRow, number>();
  let prevRankKey: number | null = null;
  let local = 0;
  rows.forEach((r, i) => {
    const rk = finalsTabRank(r, sort);
    if (i === 0 || rk == null || rk !== prevRankKey) local = i + 1;
    prevRankKey = rk;
    m.set(r, local);
  });
  return m;
}

const QUAL_TAG: Record<FinalsTeamRow['qualPath'], { label: string; cls: string } | null> = {
  preliminary: {
    label: '初赛直通',
    cls: 'bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300',
  },
  playoff: {
    label: '加赛晋级',
    cls: 'bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300',
  },
  unknown: null,
};

export function FinalsTable({
  rows,
  sort,
  province,
  query,
  changes,
  onOpen,
}: {
  rows: FinalsTeamRow[];
  sort: FinalsBoardKey;
  province: string;
  query: string;
  changes: Map<string, FinalsChange>;
  onOpen: (key: string) => void;
}) {
  const { isStarred } = useStars();
  const words = useMemo(() => query.toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const local = useMemo(() => (province ? localFinalsRanks(rows, sort) : null), [rows, province, sort]);

  const columns = useMemo(() => {
    const baseCols = [
      col.display({
        id: 'star',
        header: () => <span className="sr-only">关注</span>,
        cell: (c) => {
          const r = c.row.original;
          const sr = finalsTeamToRow(r, sort);
          return <StarButton on={isStarred(sr)} onClick={() => toggleStar(sr)} label={r.name} />;
        },
        meta: { className: 'w-9 pl-2 pr-0' },
      }),
      col.accessor((r) => undef(finalsTabRank(r, sort)), {
        id: 'rank',
        header:
          sort === 'total'
            ? '名次'
            : sort === 'recalc'
              ? '重算名次'
              : sort === 'performance'
                ? '性能名次'
                : 'Prompt 名次',
        sortFn: 'basic',
        sortUndefined: 'last',
        cell: (c) => {
          const r = c.row.original;
          const rank = finalsTabRank(r, sort);
          const ch = sort === 'total' ? changes.get(r.key) : undefined;
          return (
            <div className="flex items-center gap-1.5">
              <RankBadge rank={rank ?? 0} />
              {sort === 'recalc' ? (
                <span title={`官方当前第 ${r.rank} 名`}>
                  <RankDelta d={r.rank - r.recalcRank} />
                </span>
              ) : (
                ch && ch.prevRank != null && rank != null && <RankDelta d={ch.prevRank - rank} />
              )}
              {local && <span className="num text-[11px] text-slate-400">省内 {local.get(r)}</span>}
            </div>
          );
        },
        meta: { className: sort === 'recalc' ? 'w-[5.25rem] sm:w-[8.25rem]' : 'w-[4.5rem] sm:w-[7.5rem]' },
      }),
      col.accessor('name', {
        header: '队伍',
        sortFn: 'zh',
        cell: (c) => {
          const r = c.row.original;
          const ch = changes.get(r.key);
          const qual = QUAL_TAG[r.qualPath];
          return (
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-medium text-slate-900 dark:text-slate-100">
                  <Hl text={r.name} words={words} />
                </span>
                {ch?.kind === 'new' && (
                  <span className="badge shrink-0 bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-300">
                    新
                  </span>
                )}
                {qual && <span className={cx('badge hidden shrink-0 sm:inline-flex', qual.cls)}>{qual.label}</span>}
              </div>
              <div className="truncate text-xs text-slate-500 md:hidden dark:text-slate-400">
                <Hl text={r.school} words={words} />
                {r.province && ` · ${provinceShort(r.province)}`}
              </div>
              {sort === 'total' && (
                <div className="num mt-0.5 text-[11px] text-slate-400 sm:hidden">
                  学习 {fmtScore(r.learningScore, 2)} · 黑客松 {fmtScore(r.hackathonScore, 2)}
                </div>
              )}
              {sort === 'recalc' && (
                <div className="num mt-0.5 text-[11px] text-slate-400 sm:hidden">
                  性能 {fmtScore(r.performancePointsEst ?? 0, 1)} + Prompt {fmtScore(r.promptPointsEst ?? 0, 1)} · 官方 #{r.rank} ({fmtScore(r.totalScore, 2)})
                </div>
              )}
            </div>
          );
        },
      }),
      col.accessor('school', {
        header: '学校',
        sortFn: 'zh',
        cell: (c) => (
          <span className="block truncate">
            <Hl text={c.getValue()} words={words} />
          </span>
        ),
        meta: { className: 'hidden md:table-cell max-w-[14rem]' },
      }),
      col.accessor('province', {
        header: '省份',
        sortFn: 'zh',
        cell: (c) =>
          c.getValue() ? (
            <span title={c.getValue()}>{provinceShort(c.getValue())}</span>
          ) : (
            <span className="text-slate-300 dark:text-slate-600">—</span>
          ),
        meta: { className: 'hidden md:table-cell w-[5.5rem]' },
      }),
    ];

    if (sort === 'total') {
      return col.columns([
        ...baseCols,
        col.accessor('learningScore', {
          header: '学习分',
          sortFn: 'basic',
          sortDescFirst: true,
          cell: (c) => <span className="num text-slate-700 dark:text-slate-300">{fmtScore(c.getValue(), 2)}</span>,
          meta: { className: 'hidden sm:table-cell text-right w-[6.25rem]' },
        }),
        col.accessor('hackathonScore', {
          header: '黑客松分',
          sortFn: 'basic',
          sortDescFirst: true,
          cell: (c) => <span className="num text-slate-700 dark:text-slate-300">{fmtScore(c.getValue(), 2)}</span>,
          meta: { className: 'hidden sm:table-cell text-right w-[6.5rem]' },
        }),
        col.accessor('totalScore', {
          header: '综合分',
          sortFn: 'basic',
          sortDescFirst: true,
          cell: (c) => {
            const r = c.row.original;
            const ch = changes.get(r.key);
            return (
              <div className="flex items-center justify-end gap-1.5">
                {ch && ch.prevTotalScore != null && <ScoreDelta d={r.totalScore - ch.prevTotalScore} />}
                <span className="num font-semibold text-slate-900 dark:text-slate-100">{fmtScore(r.totalScore, 2)}</span>
              </div>
            );
          },
          meta: { className: 'text-right whitespace-nowrap w-[6.5rem] sm:w-[8rem]' },
        }),
      ]);
    }

    if (sort === 'recalc') {
      return col.columns([
        ...baseCols,
        col.accessor((r) => r.performancePointsEst ?? 0, {
          id: 'recalcPerf',
          header: '性能分',
          sortFn: 'basic',
          sortDescFirst: true,
          cell: (c) => {
            const r = c.row.original;
            return (
              <div className="num text-slate-700 dark:text-slate-300">
                <span>{fmtScore(c.getValue(), 1)}</span>
                {r.performanceRank != null && (
                  <span className="ml-1 text-[11px] text-slate-400">#{r.performanceRank}</span>
                )}
              </div>
            );
          },
          meta: { className: 'hidden sm:table-cell text-right whitespace-nowrap w-[6.5rem]' },
        }),
        col.accessor((r) => r.promptPointsEst ?? 0, {
          id: 'recalcPrompt',
          header: 'Prompt 分',
          sortFn: 'basic',
          sortDescFirst: true,
          cell: (c) => {
            const r = c.row.original;
            return (
              <div className="num text-slate-700 dark:text-slate-300">
                <span>{fmtScore(c.getValue(), 1)}</span>
                {r.promptRank != null && (
                  <span className="ml-1 text-[11px] text-slate-400">#{r.promptRank}</span>
                )}
              </div>
            );
          },
          meta: { className: 'hidden sm:table-cell text-right whitespace-nowrap w-[6.75rem]' },
        }),
        col.accessor('recalcTotalScore', {
          header: '重算总分',
          sortFn: 'basic',
          sortDescFirst: true,
          cell: (c) => {
            const r = c.row.original;
            const hint =
              r.learningScore > 0
                ? `官方当前 ${fmtScore(r.totalScore, 2)} 分（含学习分 ${fmtScore(r.learningScore, 2)}）`
                : `官方当前 ${fmtScore(r.totalScore, 2)} 分`;
            return (
              <div className="flex items-center justify-end gap-1.5" title={hint}>
                <ScoreDelta d={r.recalcTotalScore - r.totalScore} />
                <span className="num font-semibold text-slate-900 dark:text-slate-100">{fmtScore(r.recalcTotalScore, 2)}</span>
              </div>
            );
          },
          meta: { className: 'text-right whitespace-nowrap w-[7.5rem] sm:w-[9.5rem]' },
        }),
      ]);
    }

    if (sort === 'performance') {
      return col.columns([
        ...baseCols,
        col.accessor((r) => undef(r.performanceRaw), {
          id: 'performanceRaw',
          header: '性能原始分',
          sortFn: 'decimal',
          sortUndefined: 'last',
          sortDescFirst: true,
          cell: (c) => <span className="num font-semibold text-slate-900 dark:text-slate-100">{c.getValue() ?? '—'}</span>,
          meta: { className: 'text-right whitespace-nowrap w-[8rem] sm:w-[10rem]' },
        }),
        col.accessor((r) => undef(r.performancePointsEst), {
          id: 'performancePointsEst',
          header: '参考排名分',
          sortFn: 'basic',
          sortUndefined: 'last',
          sortDescFirst: true,
          cell: (c) => <span className="num text-slate-600 dark:text-slate-300">{fmtScore(c.getValue(), 1)}</span>,
          meta: { className: 'hidden sm:table-cell text-right w-[7rem]' },
        }),
      ]);
    }

    return col.columns([
      ...baseCols,
      col.accessor((r) => undef(r.promptRaw), {
        id: 'promptRaw',
        header: 'Prompt 原始分',
        sortFn: 'decimal',
        sortUndefined: 'last',
        sortDescFirst: true,
        cell: (c) => <span className="num font-semibold text-slate-900 dark:text-slate-100">{c.getValue() ?? '—'}</span>,
        meta: { className: 'text-right whitespace-nowrap w-[8.5rem] sm:w-[10.5rem]' },
      }),
      col.accessor((r) => undef(r.promptPointsEst), {
        id: 'promptPointsEst',
        header: '参考排名分',
        sortFn: 'basic',
        sortUndefined: 'last',
        sortDescFirst: true,
        cell: (c) => <span className="num text-slate-600 dark:text-slate-300">{fmtScore(c.getValue(), 1)}</span>,
        meta: { className: 'hidden sm:table-cell text-right w-[7rem]' },
      }),
    ]);
  }, [changes, isStarred, local, sort, words]);

  const table = useTable({
    features,
    data: rows,
    columns,
    getRowId: (r) => r.key,
  });

  if (!rows.length) {
    return (
      <Empty>
        {sort === 'total' || sort === 'recalc'
          ? '没有符合条件的决赛队伍'
          : sort === 'performance'
            ? '暂无有效的性能子题成绩'
            : '暂无有效的 Agent Prompt 成绩'}
      </Empty>
    );
  }

  return (
    <div className="overflow-x-auto lg:overflow-x-clip">
      <table className="w-full table-fixed text-sm">
        <thead className="z-10 bg-white/95 backdrop-blur lg:sticky lg:top-0 dark:bg-[#0f141d]/95">
          {table.getHeaderGroups().map((hg) => (
            <tr key={hg.id} className="border-b border-slate-200 text-left text-xs text-slate-500 dark:border-slate-800 dark:text-slate-400">
              {hg.headers.map((h) => {
                const meta = h.column.columnDef.meta;
                const sorted = h.column.getIsSorted();
                return (
                  <th key={h.id} className={cx('px-3 py-2.5 font-medium', meta?.className)} aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined}>
                    {h.column.getCanSort() ? (
                      <button
                        type="button"
                        className={cx('inline-flex items-center gap-1 hover:text-slate-800 dark:hover:text-slate-200', sorted && 'text-brand-600 dark:text-brand-300')}
                        onClick={h.column.getToggleSortingHandler()}
                        title="点击排序"
                      >
                        <table.FlexRender header={h} />
                        <span className="text-[10px]">{sorted === 'asc' ? '▲' : sorted === 'desc' ? '▼' : '↕'}</span>
                      </button>
                    ) : (
                      <table.FlexRender header={h} />
                    )}
                  </th>
                );
              })}
            </tr>
          ))}
        </thead>
        <tbody>
          {table.getRowModel().rows.map((row) => {
            const r = row.original;
            const sr = finalsTeamToRow(r, sort);
            const ch = changes.get(r.key);
            const starred = isStarred(sr);
            return (
              <tr
                key={row.id}
                onClick={() => onOpen(r.key)}
                className={cx(
                  'cv-row cursor-pointer border-b border-slate-100 transition-colors hover:bg-brand-50/60 dark:border-slate-800/70 dark:hover:bg-brand-500/10',
                  starred && 'bg-amber-50/70 dark:bg-amber-400/10',
                  ch && (ch.kind === 'up' || ch.kind === 'new') && 'flash',
                )}
              >
                {row.getAllCells().map((cell) => {
                  const meta = cell.column.columnDef.meta;
                  return (
                    <td key={cell.id} className={cx('px-3 py-2 align-middle', meta?.className)}>
                      <table.FlexRender cell={cell} />
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="px-4 py-3 text-xs text-slate-400">
        点击任意一行查看该队学习/黑客松分拆与晋级履历。{province ? '「省内」为当前省份筛选后的名次；' : ''}
        {sort === 'total'
          ? '综合分 = 学习得分（40）+ 黑客松得分（80），答辩规则待官方公布。'
          : sort === 'recalc'
            ? '按官方规则对当前公开榜去重重算：每队仅计最优一次，性能/Prompt 分别按子榜名次折算 max(40 − 0.5×(r−1), 0) 后与学习分求和；箭头与分差为相对官方当前总榜的变化，待官方修复后将与综合榜一致。'
            : sort === 'performance'
              ? '性能原始分 = 静态 QPS + 更新 QPS（越高越好，8 项 mysqltest 全过准入），按十进制高精度降序、同分并列；参考排名分 = max(40 − 0.5×(名次−1), 0)。'
              : 'Prompt 原始分按十进制高精度降序排列、同分并列；参考排名分 = max(40 − 0.5×(名次−1), 0)。'}
      </p>
    </div>
  );
}
