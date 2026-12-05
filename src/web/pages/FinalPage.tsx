// 决赛实时榜页（首页 /）：官方公开决赛总榜 + 性能/Prompt 子榜 + 赛程与算分规则 + 初赛/加赛跨阶段资料补全。
import { Link, useNavigate } from '@tanstack/react-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildFinalsTeamMeta,
  buildFinalsTeams,
  diffFinalsTeams,
  FINALS_CUTOFF_RANK,
  FINALS_HACKATHON_DOC_URL,
  FINALS_HACKATHON_END_AT,
  FINALS_HACKATHON_RELEASE_AT,
  FINALS_HACKATHON_URL,
  FINALS_LEARNING_END_AT,
  FINALS_LEARNING_REVIEW_END_AT,
  FINALS_LEARNING_START_AT,
  FINALS_LEARNING_URL,
  FINALS_OFFICIAL_URL,
  FINALS_RULES_URL,
  FINALS_SELFTEST_DOC_URL,
  finalsTabTeams,
  finalsTeamToRow,
  searchFinalsTeams,
  type FinalsChange,
  type FinalsTeamRow,
} from '../../shared/finals.ts';
import { fmtScore, fmtTime, timeAgo } from '../../shared/format.ts';
import { PLAYOFF_QUESTION_ID } from '../../shared/preliminary.ts';
import { filterByProvince, provinceStats } from '../../shared/province.ts';
import type { Board, FinalsBoardKey, FinalsPayload, PlayoffLeaderboard } from '../../shared/types.ts';
import { FinalsBreakdownPanel, FinalsFeedPanel } from '../components/FinalsPanels.tsx';
import { FinalsStarBar } from '../components/FinalsStarBar.tsx';
import { FinalsTable } from '../components/FinalsTable.tsx';
import { FinalTeamDialog } from '../components/FinalTeamDialog.tsx';
import { Footer } from '../components/Footer.tsx';
import { Header } from '../components/Header.tsx';
import { ProvinceMap } from '../components/ProvinceMap.tsx';
import { RegionPanel } from '../components/RegionPanel.tsx';
import { ScoreDist } from '../components/ScoreDist.tsx';
import { Sponsors } from '../components/Sponsors.tsx';
import { StarPrompt } from '../components/StarPrompt.tsx';
import { Card, Empty, Pill, Stat } from '../components/ui.tsx';
import { fetchFinalsResult, fetchPlayoffBoard, finalsCsvUrl } from '../lib/api.ts';
import { useNow } from '../lib/hooks.ts';
import { useLive } from '../lib/live.tsx';
import { finalRoute, type FinalSearch, type FinalTab } from '../router.tsx';

const REFRESH_MS = 15_000;
const VISIBILITY_REFRESH_MIN_AGE_MS = 10_000;
const SORTS: { key: FinalsBoardKey; label: string }[] = [
  { key: 'total', label: '综合榜' },
  { key: 'recalc', label: '重算综合榜' },
  { key: 'performance', label: '性能榜' },
  { key: 'prompt', label: 'Agent Prompt 榜' },
];
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

function fmtCountdown(ms: number) {
  const diff = Math.max(0, ms);
  const d = Math.floor(diff / 86_400_000);
  const h = Math.floor((diff % 86_400_000) / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  const s = Math.floor((diff % 60_000) / 1000);
  return `${d > 0 ? `${d} 天 ` : ''}${h} 小时 ${m} 分 ${s} 秒`;
}

export function FinalPage() {
  const search = finalRoute.useSearch();
  const navigate = useNavigate({ from: '/' });
  const now = useNow(1000);
  const { data: live } = useLive();
  const initialSnap = live?.snap;
  const sort: FinalsBoardKey = search.sort ?? 'total';
  const tab: FinalTab = search.tab ?? 'rank';

  const [payload, setPayload] = useState<FinalsPayload | null>(null);
  const [finalsSource, setFinalsSource] = useState<'live' | 'static'>('live');
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [playoffBoard, setPlayoffBoard] = useState<PlayoffLeaderboard | null>(null);
  const [changes, setChanges] = useState<FinalsChange[]>([]);
  const [qDraft, setQDraft] = useState(search.q ?? '');
  const prevTeamsRef = useRef<FinalsTeamRow[] | null>(null);
  const lastFetchAtRef = useRef(0);
  const inFlightRef = useRef<Promise<void> | null>(null);
  const inFlightSeqRef = useRef(0);
  const seqRef = useRef(0);

  const loadFinals = useCallback((force = false): Promise<void> => {
    if (!force && inFlightRef.current) return inFlightRef.current;
    const seq = ++seqRef.current;
    inFlightSeqRef.current = seq;
    const req = (async () => {
      try {
        const next = await fetchFinalsResult(force);
        if (seq !== seqRef.current) return;
        lastFetchAtRef.current = Date.now();
        setPayload(next.payload);
        setFinalsSource(next.source);
        setLoadError(next.payload.leaderboard.error);
      } catch (e) {
        if (seq !== seqRef.current) return;
        setLoadError(errText(e));
      } finally {
        if (inFlightSeqRef.current === seq) inFlightRef.current = null;
      }
    })();
    inFlightRef.current = req;
    return req;
  }, []);

  const handleRefresh = useCallback(() => {
    setRefreshing(true);
    void loadFinals(true).finally(() => setRefreshing(false));
  }, [loadFinals]);

  useEffect(() => {
    void loadFinals().finally(() => setLoading(false));
    const id = setInterval(() => {
      if (document.visibilityState !== 'hidden') void loadFinals(false);
    }, REFRESH_MS);
    const onVisibility = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastFetchAtRef.current >= VISIBILITY_REFRESH_MIN_AGE_MS) {
        void loadFinals(false);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadFinals]);

  // 一次性补充加赛榜单前 100 名用于标注「加赛晋级 50 强」，失败不影响决赛主流程。
  useEffect(() => {
    let active = true;
    void fetchPlayoffBoard('combined', PLAYOFF_QUESTION_ID, 1, 100)
      .then((res) => {
        if (active) setPlayoffBoard(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => setQDraft(search.q ?? ''), [search.q]);
  useEffect(() => {
    const id = setTimeout(() => {
      if (qDraft !== (search.q ?? '')) {
        void navigate({ search: (prev: FinalSearch) => ({ ...prev, q: qDraft || undefined, team: undefined }), replace: true });
      }
    }, 250);
    return () => clearTimeout(id);
  }, [qDraft, search.q, navigate]);

  const lb = payload?.leaderboard;
  const published = Boolean(lb?.published);
  const teamMeta = useMemo(
    () => buildFinalsTeamMeta(initialSnap?.boards ?? [], playoffBoard?.rows),
    [initialSnap, playoffBoard],
  );
  const teams = useMemo(() => buildFinalsTeams(lb?.rows ?? [], teamMeta), [lb?.rows, teamMeta]);

  useEffect(() => {
    if (!published || !teams.length) return;
    const prev = prevTeamsRef.current;
    if (prev) {
      const delta = diffFinalsTeams(prev, teams, Date.now());
      if (delta.length) {
        setChanges((cur) => [...delta, ...cur].slice(0, 200));
      }
    }
    prevTeamsRef.current = teams;
  }, [published, teams]);

  const changeMap = useMemo(() => {
    const m = new Map<string, FinalsChange>();
    for (const c of changes) {
      if (!m.has(c.key)) m.set(c.key, c);
    }
    return m;
  }, [changes]);

  const sorted = useMemo(() => finalsTabTeams(teams, sort), [teams, sort]);
  const provinceRows = useMemo(() => filterByProvince(sorted, search.province || ''), [sorted, search.province]);
  const shownRows = useMemo(() => searchFinalsTeams(provinceRows, search.q), [provinceRows, search.q]);

  const totalRows = useMemo(() => teams.map((t, i) => finalsTeamToRow(t, 'total', i)), [teams]);
  const provinces = useMemo(() => provinceStats(totalRows), [totalRows]);
  const distRows = useMemo(() => sorted.map((t, i) => finalsTeamToRow(t, sort, i)), [sorted, sort]);
  const distProvinceRows = useMemo(() => provinceRows.map((t, i) => finalsTeamToRow(t, sort, i)), [provinceRows, sort]);

  const baseBoard: Board = useMemo(
    () => ({
      id: `finals-${sort}`,
      title:
        sort === 'total'
          ? '决赛综合榜'
          : sort === 'recalc'
            ? '决赛重算综合榜'
            : sort === 'performance'
              ? '决赛性能榜'
              : '决赛 Agent Prompt 榜',
      kind: 'total',
      questionId: null,
      rows: distRows,
      error: loadError,
      stale: Boolean(lb?.stale),
      reportedTotal: teams.length,
      source: FINALS_OFFICIAL_URL,
    }),
    [sort, distRows, loadError, lb?.stale, teams.length],
  );
  const regionBoard: Board = useMemo(() => ({ ...baseBoard, id: 'finals-total', title: '决赛总榜', rows: totalRows }), [baseBoard, totalRows]);

  const setSearch = useCallback(
    (patch: Partial<FinalSearch>, replace = true) => {
      void navigate({ search: (prev: FinalSearch) => ({ ...prev, ...patch }), replace });
    },
    [navigate],
  );
  const setSort = (next: FinalsBoardKey) => setSearch({ sort: next === 'total' ? undefined : next, team: undefined });
  const setTab = (next: FinalTab) => setSearch({ tab: next === 'rank' ? undefined : next, team: undefined }, false);
  const openTeam = useCallback(
    (key: string) => void navigate({ search: (prev: FinalSearch) => ({ ...prev, team: key }), replace: false }),
    [navigate],
  );

  const selectedTeam = search.team ? teams.find((t) => t.key === search.team) ?? null : null;
  const top = teams.slice().sort((a, b) => a.rank - b.rank)[0] ?? null;
  const top20 = teams.slice().sort((a, b) => a.rank - b.rank)[FINALS_CUTOFF_RANK - 1] ?? null;
  const recalcOrdered = useMemo(() => finalsTabTeams(teams, 'recalc'), [teams]);
  const recalcTop = recalcOrdered[0] ?? null;
  const recalcTop20 = recalcOrdered[FINALS_CUTOFF_RANK - 1] ?? null;

  const stage = useMemo(() => {
    if (now < FINALS_LEARNING_START_AT) {
      return { pill: '决赛即将开始', tone: 'amber' as const, label: '距学习部分开始', countdown: fmtCountdown(FINALS_LEARNING_START_AT - now) };
    }
    if (now < FINALS_LEARNING_END_AT) {
      return { pill: '学习部分提测中', tone: 'green' as const, label: '距学习部分提交截止', countdown: fmtCountdown(FINALS_LEARNING_END_AT - now) };
    }
    if (now < FINALS_HACKATHON_RELEASE_AT) {
      return { pill: '等待黑客松公布', tone: 'amber' as const, label: '距黑客松赛题公布', countdown: fmtCountdown(FINALS_HACKATHON_RELEASE_AT - now) };
    }
    if (now < FINALS_HACKATHON_END_AT) {
      return { pill: '黑客松进行中', tone: 'green' as const, label: '距黑客松提测截止（24:00）', countdown: fmtCountdown(FINALS_HACKATHON_END_AT - now) };
    }
    if (now < FINALS_LEARNING_REVIEW_END_AT) {
      return { pill: '黑客松已截稿 · 学习判分中', tone: 'brand' as const, label: '距学习部分人工判分结束', countdown: fmtCountdown(FINALS_LEARNING_REVIEW_END_AT - now) };
    }
    return { pill: '决赛黑客松 / 答辩阶段', tone: 'brand' as const, label: '赛程状态', countdown: '12 月中旬线下黑客松与现场答辩' };
  }, [now]);

  const questionLinks = useMemo(() => {
    const list = payload?.questions ?? [];
    if (list.length) return list;
    return [
      { id: 600085, name: '决赛-黑客松部分', introduce: null, source: FINALS_HACKATHON_URL },
      { id: 600083, name: '决赛-学习部分', introduce: null, source: FINALS_LEARNING_URL },
    ];
  }, [payload?.questions]);

  const tabs: [FinalTab, string][] = [
    ['rank', '排行榜'],
    ['dist', '分数分布'],
    ['region', '省份与学校'],
    ['breakdown', '分数构成'],
  ];

  const hero = (
    <section className="card px-4 py-4 sm:px-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:gap-x-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight">2026 OceanBase 数据库大赛 · 决赛实时榜</h1>
            <Pill tone={stage.tone}>{stage.pill}</Pill>
            <Pill tone={published ? 'green' : 'amber'}>{published ? '官方榜单已开放' : '做题榜暂未开放'}</Pill>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-xs sm:text-sm">
            <span className="badge bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">学习部分 40 分（原始 × 0.4）</span>
            <span className="badge bg-sky-50 text-sky-700 dark:bg-sky-500/15 dark:text-sky-300">性能排名分 40 分（静态 QPS + 更新 QPS）</span>
            <span className="badge bg-violet-50 text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">Agent Prompt 排名分 40 分</span>
            <span className="text-slate-500 dark:text-slate-400">实时榜满分 120 分 · 全国奖项 20 队 · 答辩规则待公布</span>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-slate-500 sm:text-sm dark:text-slate-400">
            黑客松题目「基于 seekdb 的图文混合检索与性能优化」已开赛（12-05 08:00 ~ 24:00，每队限 5 次），性能与 Prompt 子榜分别按名次折算：<span className="num">max(40 − 0.5 × (r − 1), 0)</span>。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {questionLinks.map((q) => (
            <a key={q.id} className="btn" href={q.source} target="_blank" rel="noreferrer">
              {q.name} ({q.id}) ↗
            </a>
          ))}
          <a className="btn" href={FINALS_HACKATHON_DOC_URL} target="_blank" rel="noreferrer">
            黑客松赛题 ↗
          </a>
          <a className="btn" href={FINALS_SELFTEST_DOC_URL} target="_blank" rel="noreferrer">
            自测说明 ↗
          </a>
          <a className="btn" href={FINALS_OFFICIAL_URL} target="_blank" rel="noreferrer">
            官方决赛榜 ↗
          </a>
          <a className="btn" href={FINALS_RULES_URL} target="_blank" rel="noreferrer">
            算分规则 ↗
          </a>
          <button
            type="button"
            className="btn"
            disabled={refreshing}
            onClick={handleRefresh}
          >
            {refreshing ? '刷新中…' : '刷新'}
          </button>
        </div>
      </div>

      <div className="mt-3 grid gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600 sm:grid-cols-3 dark:border-slate-800 dark:text-slate-300">
        <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/40">
          <div className="font-medium text-slate-800 dark:text-slate-100">1. 学习部分（600083）</div>
          <div className="mt-0.5 text-slate-500 dark:text-slate-400">12-02 ~ 12-04 提测已截止，12-05 ~ 12-06 人工判分（原始分 × 0.4，满分 40 分）</div>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/40">
          <div className="font-medium text-slate-800 dark:text-slate-100">2. 黑客松部分（600085）</div>
          <div className="mt-0.5 text-slate-500 dark:text-slate-400">12-05 08:00 ~ 24:00 · 限 5 次提交；8 项 mysqltest 准入，性能 = 静态 + 更新 QPS，与 agent/conversation.json 同提交评测</div>
        </div>
        <div className="rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/40">
          <div className="font-medium text-slate-800 dark:text-slate-100">3. 线下答辩与奖项</div>
          <div className="mt-0.5 text-slate-500 dark:text-slate-400">12 月中旬线下答辩（规则与权重待公布）；全国奖项共 20 支队伍（1+1+2+3+13）</div>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-slate-500 dark:text-slate-400">
        <span>
          {stage.label} <b className="num font-semibold text-brand-600 dark:text-brand-300">{stage.countdown}</b>
        </span>
        {lb?.at ? <span>最近抓取：{fmtTime(lb.at)}（北京时间）</span> : null}
      </div>

      {loadError && (
        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          决赛榜单拉取异常：{loadError}
        </div>
      )}
    </section>
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <title>决赛实时榜 - OceanBase 榜单实时看板</title>
      <Header
        live={{
          updatedAt: lb && lb.at > 0 ? lb.at : null,
          source: finalsSource,
          error: loadError,
          isFetching: loading || refreshing,
          intervalMs: REFRESH_MS,
          onRefresh: handleRefresh,
        }}
      />
      <main className="mx-auto w-full max-w-[1440px] flex-1 space-y-4 px-4 py-4 sm:px-6 sm:py-5">
        {loading && !payload ? (
          <Card>
            <div className="animate-pulse space-y-2 py-4" aria-busy="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="h-9 rounded bg-slate-100 dark:bg-slate-800/60" />
              ))}
            </div>
          </Card>
        ) : (
          <>
            {hero}

            {!published ? (
              <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
                <Card>
                  <div className="space-y-4 py-8 text-center">
                    <div className="mx-auto inline-flex rounded-full bg-amber-50 px-3 py-1 text-xs font-medium text-amber-700 dark:bg-amber-500/15 dark:text-amber-300">
                      决赛做题榜暂未开放
                    </div>
                    <h2 className="text-lg font-semibold">等待官方决赛榜单开放</h2>
                    <p className="mx-auto max-w-xl text-sm leading-relaxed text-slate-500 dark:text-slate-400">
                      当前官方接口（<code className="text-xs">finals/publicLeaderboard</code>）返回 <code className="text-xs">published: false</code>。页面每 15 秒自动检查一次开榜状态，开榜后将自动切换为决赛综合榜、性能榜与 Agent Prompt 榜。
                    </p>
                    <div className="flex flex-wrap justify-center gap-2 pt-1">
                      <Link to="/playoff" search={{}} className="btn">
                        查看加赛榜 →
                      </Link>
                      <Link to="/preliminary" search={{}} className="btn">
                        查看初赛榜单 →
                      </Link>
                    </div>
                  </div>
                </Card>
                <aside className="space-y-4">
                  <Sponsors />
                </aside>
              </div>
            ) : (
              <>
                <FinalsStarBar teams={teams} onOpen={openTeam} />

                <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
                  <Stat
                    label="上榜队伍"
                    value={teams.length}
                    sub={`性能 ${teams.filter((t) => t.performanceRaw != null).length} 队 · Prompt ${teams.filter((t) => t.promptRaw != null).length} 队`}
                    tone="brand"
                  />
                  <Stat
                    label={sort === 'recalc' ? '重算榜首' : '综合榜首'}
                    value={sort === 'recalc' ? (recalcTop?.name ?? '—') : (top?.name ?? '—')}
                    sub={
                      sort === 'recalc'
                        ? recalcTop
                          ? `重算 ${fmtScore(recalcTop.recalcTotalScore, 2)}（性能 ${fmtScore(recalcTop.performancePointsEst ?? 0, 1)} + Prompt ${fmtScore(recalcTop.promptPointsEst ?? 0, 1)}${recalcTop.learningScore > 0 ? ` + 学习 ${fmtScore(recalcTop.learningScore, 2)}` : ''}）`
                          : '暂无成绩'
                        : top
                          ? `总分 ${fmtScore(top.totalScore, 2)}（学习 ${fmtScore(top.learningScore, 2)} + 黑客松 ${fmtScore(top.hackathonScore, 2)}）`
                          : '暂无成绩'
                    }
                  />
                  <Stat
                    label={sort === 'recalc' ? `重算前 ${FINALS_CUTOFF_RANK} 名线` : `前 ${FINALS_CUTOFF_RANK} 名线`}
                    value={fmtScore((sort === 'recalc' ? recalcTop20?.recalcTotalScore : top20?.totalScore) ?? null, 2)}
                    sub={
                      sort === 'recalc'
                        ? recalcTop20
                          ? `第 ${FINALS_CUTOFF_RANK} 名：${recalcTop20.name} · 官方线 ${fmtScore(top20?.totalScore ?? null, 2)}`
                          : `当前上榜 ${teams.length} 队，不足 ${FINALS_CUTOFF_RANK} 队`
                        : top20
                          ? `第 ${FINALS_CUTOFF_RANK} 名：${top20.name}`
                          : `当前上榜 ${teams.length} 队，不足 ${FINALS_CUTOFF_RANK} 队`
                    }
                  />
                  <Stat
                    label="数据更新"
                    value={lb?.at ? timeAgo(lb.at, now) : '—'}
                    sub={lb?.stale ? '上游异常 · 上次数据' : '每 15 秒自动刷新'}
                  />
                </div>

                <div className="card flex flex-wrap items-center gap-2 px-4 py-3">
                  <div className="inline-flex rounded-lg border border-slate-200 p-0.5 dark:border-slate-700" role="group" aria-label="榜单视图">
                    {SORTS.map((s) => (
                      <button
                        key={s.key}
                        type="button"
                        className={`rounded-md px-3 py-1.5 text-sm ${sort === s.key ? 'bg-brand-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'}`}
                        aria-pressed={sort === s.key}
                        onClick={() => setSort(s.key)}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>
                  <select
                    className="input max-w-[10rem] py-1.5"
                    value={search.province ?? ''}
                    onChange={(e) => setSearch({ province: e.target.value || undefined, team: undefined })}
                    aria-label="省份"
                  >
                    <option value="">全部省份</option>
                    {provinces
                      .filter((p) => p.province)
                      .map((p) => (
                        <option key={p.province} value={p.province}>
                          {p.province}（{p.teams}）
                        </option>
                      ))}
                  </select>
                  <input
                    className="input min-w-[10rem] flex-1 py-1.5"
                    value={qDraft}
                    onChange={(e) => setQDraft(e.target.value)}
                    placeholder="搜索队伍 / 学校 / 导师 / 省份"
                    aria-label="搜索队伍"
                  />
                  <span className="text-xs text-slate-500">
                    显示 {shownRows.length} / {sorted.length} 队
                  </span>
                  {(search.province || search.q) && (
                    <button
                      type="button"
                      className="btn py-1.5"
                      onClick={() => {
                        setQDraft('');
                        setSearch({ province: undefined, q: undefined, team: undefined });
                      }}
                    >
                      清除筛选
                    </button>
                  )}
                  <a className="btn py-1.5" href={finalsCsvUrl(sort, search.province || '')}>
                    导出 CSV
                  </a>
                </div>

                <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
                  <section className="card min-w-0 overflow-hidden lg:flex lg:min-h-[calc(100dvh-5rem)] lg:flex-col">
                    <nav className="flex shrink-0 gap-4 overflow-x-auto border-b border-slate-200 px-4 pt-2 dark:border-slate-700" aria-label="决赛视图">
                      {tabs.map(([id, label]) => (
                        <button
                          key={id}
                          type="button"
                          className={`tab whitespace-nowrap ${tab === id ? 'tab-active' : ''}`}
                          aria-current={tab === id ? 'page' : undefined}
                          onClick={() => setTab(id)}
                        >
                          {label}
                        </button>
                      ))}
                    </nav>
                    <div className={tab === 'rank' ? 'min-w-0 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:[contain:size]' : 'min-w-0 p-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto lg:[contain:size]'}>
                      {tab === 'rank' && (
                        teams.length === 0 ? (
                          <div className="py-16">
                            <Empty>
                              官方决赛实时榜已开放，当前暂无已评出成绩（黑客松 12-05 08:00 ~ 24:00 进行中，学习部分 12-05 ~ 12-06 人工判分）；页面每 15 秒自动刷新。
                            </Empty>
                          </div>
                        ) : (
                          <>
                            {sort === 'recalc' && (
                              <div className="mx-3 mt-3 rounded-lg border border-amber-200/80 bg-amber-50/70 px-3.5 py-2 text-xs leading-relaxed text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                                官方暂将同队多次历史提交计入排名池，待官方修复前本榜按每队仅计一次最优成绩（学习分 + 性能与 Prompt 子榜参考排名分）重算，供提前评估真实排名与前 {FINALS_CUTOFF_RANK} 名线。
                              </div>
                            )}
                            <FinalsTable
                              rows={shownRows}
                              sort={sort}
                              province={search.province || ''}
                              query={search.q || ''}
                              changes={changeMap}
                              onOpen={openTeam}
                            />
                          </>
                        )
                      )}
                      {tab === 'dist' && (
                        <ScoreDist
                          board={baseBoard}
                          rows={distProvinceRows}
                          province={search.province || ''}
                          digits={sort === 'total' || sort === 'recalc' ? 2 : 4}
                          tiers={[1, 3, 10, FINALS_CUTOFF_RANK, 50]}
                          nextTiers={[50, FINALS_CUTOFF_RANK, 10, 3, 1]}
                          onOpen={openTeam}
                        />
                      )}
                      {tab === 'region' && (
                        totalRows.length === 0 ? (
                          <Empty>暂无上榜队伍，出分后将展示省份与学校分布。</Empty>
                        ) : (
                          <RegionPanel
                            board={regionBoard}
                            rows={totalRows}
                            provinces={provinces}
                            province={search.province || ''}
                            onProvince={(p) => setSearch({ province: p || undefined, team: undefined })}
                            onSchool={(school) => {
                              setQDraft(school);
                              setSearch({ q: school, team: undefined });
                            }}
                          />
                        )
                      )}
                      {tab === 'breakdown' && <FinalsBreakdownPanel teams={provinceRows} onOpen={openTeam} />}
                    </div>
                  </section>

                  <aside className="space-y-4">
                    <Sponsors />
                    <ProvinceMap
                      stats={provinces}
                      province={search.province || ''}
                      onPick={(p) => setSearch({ province: p === search.province ? undefined : p, team: undefined })}
                    />
                    <FinalsFeedPanel changes={changes} province={search.province || ''} onOpen={openTeam} />
                  </aside>
                </div>
              </>
            )}
          </>
        )}
      </main>
      <Footer />
      <StarPrompt />
      {selectedTeam && <FinalTeamDialog team={selectedTeam} onClose={() => setSearch({ team: undefined })} />}
    </div>
  );
}
