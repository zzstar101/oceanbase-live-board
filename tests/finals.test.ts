import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createApi } from '../src/server/app.ts';
import { finalsTeamsToCsv } from '../src/server/csv.ts';
import { getFinalsLeaderboard, getFinalsPayload, normalizeFinalsLeaderboard, normalizeFinalsRow } from '../src/server/finals.ts';
import { clearCache, setFetch, type FetchFn } from '../src/server/upstream.ts';
import { resolveHeaderStatus } from '../src/web/components/Header.tsx';
import type { LiveValue } from '../src/web/lib/live.tsx';
import {
  buildFinalsTeamMeta,
  buildFinalsTeams,
  compareDecimalDesc,
  diffFinalsTeams,
  finalsRankPoints,
  finalsTabRank,
  finalsTabScore,
  finalsTabTeams,
} from '../src/shared/finals.ts';
import { filterPreliminaryBoards, filterPreliminaryQuestions } from '../src/shared/preliminary.ts';
import type { Board, FinalsRow, PlayoffRow, Row } from '../src/shared/types.ts';

const makeRow = (p: Partial<Row>): Row => ({
  rank: 1,
  name: '队',
  school: '',
  advisor: '',
  province: '',
  score: 620,
  rawScore: 620000,
  bestSubmit: null,
  updated: null,
  userId: null,
  groupId: 1,
  recordId: null,
  ...p,
});

describe('preliminary question/board isolation', () => {
  test('excludes playoff 600081, finals 600083, and future 决赛/黑客松 questions while preserving test IDs', () => {
    const campQuestions = [
      { id: 600071, name: 'seekdb 基础实践' },
      { id: 600081, name: '轻量向量数据库（MiniVectorDB）' },
      { id: 600083, name: '决赛-学习部分' },
      { id: 600084, name: '决赛-黑客松' },
      { id: 600085, name: '黑客松性能评测' },
    ];
    expect(filterPreliminaryQuestions(campQuestions, { campId: 21 }).map((q) => q.id)).toEqual([600071]);
    expect(
      filterPreliminaryQuestions(campQuestions, {
        campId: 21,
        preCompetitionIds: new Set([600071, 600081]),
        finalCompetitionIds: new Set([600084]),
      }).map((q) => q.id),
    ).toEqual([600071]);

    // Synthetic IDs in unit test fixtures stay untouched
    expect(filterPreliminaryQuestions([{ id: 1, name: '赛道一' }, { id: 600083, name: '决赛-学习部分' }]).map((q) => q.id)).toEqual([1]);

    const boards = [
      { id: 'total', kind: 'total', questionId: null, title: '总榜' },
      { id: 'q600071', kind: 'track', questionId: 600071, title: 'seekdb' },
      { id: 'q600081', kind: 'track', questionId: 600081, title: 'MiniVectorDB' },
      { id: 'q600083', kind: 'track', questionId: 600083, title: '决赛-学习部分' },
      { id: 'q600084', kind: 'track', questionId: 600084, title: '决赛-黑客松' },
    ];
    expect(filterPreliminaryBoards(boards, 21).map((b) => b.id)).toEqual(['total', 'q600071']);
  });
});

describe('finals normalization, decimal sort, enrichment, and diff', () => {
  test('normalizeFinalsRow & normalizeFinalsLeaderboard validate fields and deduplicate groupId', () => {
    expect(normalizeFinalsRow({ rank: 0, groupId: 1 })).toBeNull();
    const unpub = normalizeFinalsLeaderboard({ campId: 21, published: false, rows: [{ rank: 1, groupId: 1 }] }, 21);
    expect(unpub.published).toBe(false);
    expect(unpub.rows).toEqual([]);

    const pub = normalizeFinalsLeaderboard(
      {
        campId: 21,
        published: true,
        rows: [
          {
            rank: 1,
            groupId: 101,
            groupName: '星辰队',
            schoolNames: ['北京大学', '清华大学'],
            totalScore: 115.5,
            learningScore: 38,
            hackathonScore: 77.5,
            performanceRaw: '1234.567890123456789',
            promptRaw: '95.50',
          },
          {
            rank: 2,
            groupId: 101,
            groupName: '重复ID',
            schoolNames: [],
            totalScore: 10,
            learningScore: 10,
            hackathonScore: 0,
            performanceRaw: null,
            promptRaw: null,
          },
        ],
      },
      21,
    );
    expect(pub.published).toBe(true);
    expect(pub.rows).toHaveLength(1);
    expect(pub.rows[0]).toMatchObject({
      groupId: 101,
      schoolNames: ['北京大学', '清华大学'],
      performanceRaw: '1234.567890123456789',
      promptRaw: '95.50',
    });
  });

  test('high-precision decimal comparison & 1,1,3 tie ranking + rank points', () => {
    expect(compareDecimalDesc('100.0000000000000002', '100.0000000000000001')).toBeLessThan(0);
    expect(compareDecimalDesc('10.50', '010.5')).toBe(0);
    expect(finalsRankPoints(1)).toBe(40);
    expect(finalsRankPoints(80)).toBe(0.5);
    expect(finalsRankPoints(81)).toBe(0);

    const rows: FinalsRow[] = [
      {
        rank: 1,
        groupId: 1,
        groupName: 'A',
        schoolNames: ['川大'],
        totalScore: 100,
        learningScore: 40,
        hackathonScore: 60,
        performanceRaw: '100.0000000000000001',
        performanceScore: 100,
        promptRaw: '90.0',
        promptScore: 90,
      },
      {
        rank: 2,
        groupId: 2,
        groupName: 'B',
        schoolNames: [],
        totalScore: 98,
        learningScore: 38,
        hackathonScore: 60,
        performanceRaw: '100.0000000000000002',
        performanceScore: 100,
        promptRaw: '90',
        promptScore: 90,
      },
      {
        rank: 3,
        groupId: 3,
        groupName: 'C',
        schoolNames: ['浙大'],
        totalScore: 90,
        learningScore: 30,
        hackathonScore: 60,
        performanceRaw: null,
        performanceScore: null,
        promptRaw: '85',
        promptScore: 85,
      },
    ];

    const prelimRows = Array.from({ length: 52 }, (_, i) =>
      makeRow({
        rank: i < 50 ? 1 : 51,
        groupId: i + 1,
        name: `队${i + 1}`,
        province: i === 1 ? '四川省' : '北京市',
        advisor: i === 1 ? '张老师' : '',
        school: '四川大学',
      }),
    );
    const totalBoard: Board = {
      id: 'total',
      title: '总榜',
      kind: 'total',
      questionId: null,
      rows: prelimRows,
      error: null,
      stale: false,
      reportedTotal: 52,
      source: 'https://open.oceanbase.com',
    };
    const playoffRows: PlayoffRow[] = [
      {
        groupId: 51,
        groupName: '队51',
        performance: 1000,
        performancePoints: 40,
        performanceRank: 1,
        promptRawScore: 90,
        promptPoints: 40,
        promptRank: 1,
        combinedRank: 1,
        playoffScore: 80,
        preliminaryScore: 590,
        totalScore: 670,
        submittedAt: 1794888203000,
      },
    ];
    // Include groupId 51 in finals rows to check playoff qualPath too
    rows.push({
      rank: 4,
      groupId: 51,
      groupName: '队51',
      schoolNames: ['复旦大学'],
      totalScore: 88,
      learningScore: 36,
      hackathonScore: 52,
      performanceRaw: '100.0000000000000002',
      performanceScore: 100,
      promptRaw: '80',
      promptScore: 80,
    });

    const meta = buildFinalsTeamMeta([totalBoard], playoffRows);
    const teams = buildFinalsTeams(rows, meta);
    const perfSorted = finalsTabTeams(teams, 'performance');
    expect(perfSorted.map((t) => t.groupId)).toEqual([2, 51, 1]);
    expect(perfSorted.map((t) => t.performanceRank)).toEqual([1, 1, 3]);

    const promptSorted = finalsTabTeams(teams, 'prompt');
    expect(promptSorted.map((t) => [t.groupId, t.promptRank])).toEqual([
      [1, 1],
      [2, 1],
      [3, 3],
      [51, 4],
    ]);

    const t2 = teams.find((t) => t.groupId === 2)!;
    expect(t2.school).toBe('四川大学'); // fallback when schoolNames is empty
    expect(t2.province).toBe('四川省');
    expect(t2.advisor).toBe('张老师');
    expect(t2.qualPath).toBe('preliminary');

    const t51 = teams.find((t) => t.groupId === 51)!;
    expect(t51.qualPath).toBe('playoff');
    expect(t51.playoffRank).toBe(1);

    const learnSorted = finalsTabTeams(teams, 'learning');
    expect(learnSorted.map((t) => [t.groupId, t.learningRank, t.learningScore, t.learningRawEst])).toEqual([
      [1, 1, 40, 100],
      [2, 2, 38, 95],
      [51, 3, 36, 90],
      [3, 4, 30, 75],
    ]);
    expect(finalsTabRank(learnSorted[0]!, 'learning')).toBe(1);
    expect(finalsTabScore(learnSorted[0]!, 'learning')).toBe(40);

    // Explicit 1,1,3 tie verification and 0-score exclusion on learning leaderboard
    const learnTiedTeams = buildFinalsTeams([
      { ...rows[0]!, rank: 2, groupId: 11, groupName: 'L1', learningScore: 38.4, totalScore: 50 },
      { ...rows[0]!, rank: 1, groupId: 12, groupName: 'L2', learningScore: 38.4, totalScore: 90 },
      { ...rows[0]!, rank: 3, groupId: 13, groupName: 'L3', learningScore: 36, totalScore: 40 },
      { ...rows[0]!, rank: 4, groupId: 14, groupName: 'L0', learningScore: 0, totalScore: 20 },
    ]);
    expect(finalsTabTeams(learnTiedTeams, 'learning').map((t) => [t.groupId, t.learningRank, t.learningRawEst])).toEqual([
      [12, 1, 96],
      [11, 1, 96],
      [13, 3, 90],
    ]);
    const ungraded = learnTiedTeams.find((t) => t.groupId === 14)!;
    expect(ungraded.learningRank).toBeNull();
    expect(ungraded.learningRawEst).toBeNull();
    expect(finalsTabRank(ungraded, 'learning')).toBeNull();
    expect(finalsTabScore(ungraded, 'learning')).toBeNull();

    const updated = teams.map((t) => (t.groupId === 1 ? { ...t, totalScore: 112, learningScore: 40, hackathonScore: 72 } : t));
    const diff = diffFinalsTeams(teams, updated, 123456);
    expect(diff).toHaveLength(1);
    expect(diff[0]).toMatchObject({ groupId: 1, kind: 'up', prevTotalScore: 100, totalScore: 112 });
  });

  test('finalsTeamsToCsv outputs BOM, CRLF, and formula protection', () => {
    const [team] = buildFinalsTeams([
      {
        rank: 1,
        groupId: 9,
        groupName: '=SUM(1,2)',
        schoolNames: ['电子科大'],
        totalScore: 110,
        learningScore: 38,
        hackathonScore: 72,
        performanceRaw: '5555.123456',
        performanceScore: 5555.123456,
        promptRaw: '91.5',
        promptScore: 91.5,
      },
    ]);
    const csv = finalsTeamsToCsv([team!]);
    expect(csv.startsWith('\ufeff')).toBe(true);
    const [head, body] = csv.slice(1).split('\r\n');
    expect(head).toContain('learningScore,learningRank,learningRawEst');
    expect(head).toContain('performanceRaw');
    expect(body).toContain("'=SUM(1,2)");
    expect(body).toContain(',38,1,95,');
    expect(body).toContain('5555.123456');
  });
});

describe('Hono /api/finals and /api/finals/export.csv', () => {
  const state = { published: false };
  const mockFetch: FetchFn = async (input) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    const ok = (data: unknown) => Response.json({ code: 200, data });
    if (url.pathname.endsWith('finals/publicLeaderboard')) {
      return ok({
        campId: 21,
        published: state.published,
        rows: state.published
          ? [
              {
                rank: 1,
                groupId: 1,
                groupName: '冠军队',
                schoolNames: ['浙江大学'],
                totalScore: 115,
                learningScore: 39,
                hackathonScore: 76,
                performanceRaw: '9999.123456',
                promptRaw: '94',
              },
              {
                rank: 2,
                groupId: 2,
                groupName: '亚军队',
                schoolNames: ['川大'],
                totalScore: 105,
                learningScore: 35,
                hackathonScore: 70,
                performanceRaw: '8888.123',
                promptRaw: '90',
              },
            ]
          : [],
      });
    }
    if (url.pathname.endsWith('webQueryTestPlatformQuestionList')) {
      return ok({
        list: [
          { id: 600071, questionName: 'seekdb 基础实践', sort: 3 },
          { id: 600085, questionName: '决赛-黑客松部分', sort: 0, introduce: '<p>黑客松</p>' },
          { id: 600083, questionName: '决赛-学习部分', sort: 0, introduce: '<p>学习部分</p>' },
        ],
      });
    }
    if (url.pathname.endsWith('submissionOptions')) {
      const qid = Number(url.searchParams.get('questionId'));
      if (qid === 600085) {
        return ok({ managed: true, available: true, maxScore: '80', resultFormat: 'FINAL_HACKATHON', questionId: 600085, campId: 21 });
      }
      return ok({ managed: true, available: true, maxScore: '100', resultFormat: 'FINAL_LEARNING', questionId: 600083, campId: 21 });
    }
    if (url.pathname.endsWith('queryTestPlatformCampDetail')) {
      return ok({ id: 21, campName: '2026数据库大赛', preCompetitionIds: '600071,600081', finalCompetitionIds: '' });
    }
    if (url.pathname.endsWith('queryCompetitionScoreList')) {
      return ok({
        total: 2,
        list: [
          { groupId: 1, groupName: '冠军队', graduationSchool: '浙江大学', provinceName: '浙江省', webTotalScore: 620 },
          { groupId: 2, groupName: '亚军队', graduationSchool: '四川大学', provinceName: '四川省', webTotalScore: 620 },
        ],
      });
    }
    if (url.pathname.endsWith('queryTestPlatformScoreList')) {
      return ok({ list: [] });
    }
    if (url.pathname.endsWith('playoff/leaderboard')) {
      return ok({ rows: [], total: 0, provisional: true });
    }
    return new Response('not found', { status: 404 });
  };

  beforeEach(() => {
    clearCache();
    state.published = false;
    setFetch(mockFetch);
  });
  afterEach(() => clearCache());

  test('getFinalsPayload & routes return unpublished state cleanly and export filtered CSV when published', async () => {
    const app = createApi({ runtime: 'bun', pushIntervalMs: null });
    const unpubRes = await app.request('/api/finals');
    expect(unpubRes.status).toBe(200);
    const unpub = await unpubRes.json();
    expect(unpub.leaderboard.published).toBe(false);
    expect(unpub.questions.map((q: any) => q.id)).toEqual([600085, 600083]);
    expect(unpub.hackathonSubmission?.maxScore).toBe(80);

    state.published = true;
    clearCache();
    const payload = await getFinalsPayload({ force: true });
    expect(payload.leaderboard.published).toBe(true);
    expect(payload.leaderboard.rows).toHaveLength(2);

    const badSort = await app.request('/api/finals/export.csv?sort=invalid');
    expect(badSort.status).toBe(400);

    const csvRes = await app.request('/api/finals/export.csv?sort=performance&province=' + encodeURIComponent('四川省'));
    expect(csvRes.status).toBe(200);
    const csvText = await csvRes.text();
    expect(csvText).toContain('亚军队');
    expect(csvText).not.toContain('冠军队');
    expect(csvText).toContain('8888.123');

    const learnCsvRes = await app.request('/api/finals/export.csv?sort=learning');
    expect(learnCsvRes.status).toBe(200);
    const learnCsvLines = (await learnCsvRes.text()).trim().split('\r\n');
    expect(learnCsvLines).toHaveLength(3);
    expect(learnCsvLines[0]).toContain('learningRank,learningRawEst');
    expect(learnCsvLines[1]).toContain('冠军队');
    expect(learnCsvLines[1]).toContain(',39,1,97.5,');
    expect(learnCsvLines[2]).toContain('亚军队');
    expect(learnCsvLines[2]).toContain(',35,2,87.5,');
  });

  test('/api/finals/export.csv?sort=learning filters out 0-score teams and respects province filter', async () => {
    const app = createApi({ runtime: 'bun', pushIntervalMs: null });
    setFetch(async (input) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const ok = (data: unknown) => Response.json({ code: 200, data });
      if (url.pathname.endsWith('finals/publicLeaderboard')) {
        return ok({
          campId: 21,
          published: true,
          rows: [
            { rank: 1, groupId: 1, groupName: '高分A', schoolNames: ['浙江大学'], totalScore: 100, learningScore: 39.2, hackathonScore: 60.8, performanceRaw: '80', promptRaw: '90' },
            { rank: 2, groupId: 2, groupName: '零分队', schoolNames: ['四川大学'], totalScore: 70, learningScore: 0, hackathonScore: 70, performanceRaw: '90', promptRaw: '80' },
            { rank: 3, groupId: 3, groupName: '同分B', schoolNames: ['四川大学'], totalScore: 80, learningScore: 38.4, hackathonScore: 41.6, performanceRaw: '70', promptRaw: '70' },
            { rank: 4, groupId: 4, groupName: '同分C', schoolNames: ['北京大学'], totalScore: 60, learningScore: 38.4, hackathonScore: 21.6, performanceRaw: '60', promptRaw: '60' },
          ],
        });
      }
      if (url.pathname.endsWith('queryCompetitionScoreList')) {
        return ok({
          total: 2,
          list: [
            { groupId: 2, groupName: '零分队', graduationSchool: '四川大学', provinceName: '四川省', webTotalScore: 610 },
            { groupId: 3, groupName: '同分B', graduationSchool: '四川大学', provinceName: '四川省', webTotalScore: 605 },
          ],
        });
      }
      if (url.pathname.endsWith('webQueryTestPlatformQuestionList')) return ok({ list: [] });
      if (url.pathname.endsWith('queryTestPlatformCampDetail')) return ok({ id: 21, campName: '2026', preCompetitionIds: '', finalCompetitionIds: '' });
      if (url.pathname.endsWith('playoff/leaderboard')) return ok({ rows: [], total: 0, provisional: true });
      return ok({ list: [] });
    });

    const allRes = await app.request('/api/finals/export.csv?sort=learning');
    expect(allRes.status).toBe(200);
    const allLines = (await allRes.text()).trim().split('\r\n');
    expect(allLines).toHaveLength(4);
    expect(allLines[1]).toContain('高分A');
    expect(allLines[2]).toContain('同分B');
    expect(allLines[2]).toContain(',38.4,2,96,');
    expect(allLines[3]).toContain('同分C');
    expect(allLines[3]).toContain(',38.4,2,96,');
    expect(allLines.join('\n')).not.toContain('零分队');

    const provRes = await app.request('/api/finals/export.csv?sort=learning&province=' + encodeURIComponent('四川省'));
    expect(provRes.status).toBe(200);
    const provLines = (await provRes.text()).trim().split('\r\n');
    expect(provLines).toHaveLength(2);
    expect(provLines[1]).toContain('同分B');
  });

  test('getFinalsLeaderboard uses cache for force=false and bypasses cache for force=true', async () => {
    let calls = 0;
    setFetch(async (input) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      if (url.pathname.endsWith('finals/publicLeaderboard')) {
        calls++;
        return Response.json({
          code: 200,
          data: {
            campId: 21,
            published: true,
            rows: [
              {
                rank: 1,
                groupId: calls,
                groupName: `队${calls}`,
                schoolNames: [],
                totalScore: 50 + calls,
                learningScore: 0,
                hackathonScore: 50 + calls,
                performanceRaw: '70',
                promptRaw: null,
              },
            ],
          },
        });
      }
      return new Response('not found', { status: 404 });
    });

    const first = await getFinalsLeaderboard({ force: false });
    const cachedHit = await getFinalsLeaderboard({ force: false });
    expect(calls).toBe(1);
    expect(cachedHit.rows[0]?.groupId).toBe(first.rows[0]?.groupId);

    const forced = await getFinalsLeaderboard({ force: true });
    expect(calls).toBe(2);
    expect(forced.rows[0]?.groupId).toBe(2);
  });
});

describe('Header status override for finals synchronization', () => {
  const prelimRefresh = () => {};
  const finalsRefresh = () => {};
  const prelimGenIso = '2026-12-05T11:00:00.000Z';
  const liveCtx: LiveValue = {
    data: {
      snap: {
        campId: 21,
        generatedAt: prelimGenIso,
        boards: [],
        push: { intervalMs: 15_000, clients: 3 },
      },
      source: 'live',
      receivedAt: Date.parse(prelimGenIso),
    },
    error: null,
    isFetching: false,
    stream: 'open',
    refresh: prelimRefresh,
  };

  test('falls back to preliminary useLive status when override is omitted', () => {
    const status = resolveHeaderStatus(liveCtx);
    expect(status.tone).toBe('green');
    expect(status.label).toBe('实时推送');
    expect(status.genVerb).toBe('生成');
    expect(status.gen).toBe(Date.parse(prelimGenIso));
    expect(status.refresh).toBe(prelimRefresh);
  });

  test('binds Header status and refresh action to finals override across states', () => {
    const finalsAt = Date.parse('2026-12-05T11:35:00.000Z');
    const liveStatus = resolveHeaderStatus(liveCtx, {
      updatedAt: finalsAt,
      source: 'live',
      error: null,
      isFetching: true,
      intervalMs: 15_000,
      onRefresh: finalsRefresh,
    });
    expect(liveStatus).toMatchObject({
      tone: 'blue',
      label: '自动刷新',
      hint: '每 15 秒自动刷新一次',
      gen: finalsAt,
      genVerb: '抓取',
      isFetching: true,
    });
    expect(liveStatus.refresh).toBe(finalsRefresh);

    const staticStatus = resolveHeaderStatus(liveCtx, {
      updatedAt: finalsAt,
      source: 'static',
      error: null,
      isFetching: false,
      onRefresh: finalsRefresh,
    });
    expect(staticStatus.tone).toBe('amber');
    expect(staticStatus.label).toBe('静态快照');

    const staleErrStatus = resolveHeaderStatus(liveCtx, {
      updatedAt: finalsAt,
      source: 'live',
      error: '上游超时',
      isFetching: false,
      onRefresh: finalsRefresh,
    });
    expect(staleErrStatus.tone).toBe('amber');
    expect(staleErrStatus.label).toBe('刷新失败');
    expect(staleErrStatus.hint).toContain('上游超时');
    expect(staleErrStatus.gen).toBe(finalsAt);

    const initialErrStatus = resolveHeaderStatus(liveCtx, {
      updatedAt: 0,
      source: 'live',
      error: 'HTTP 502',
      isFetching: false,
      onRefresh: finalsRefresh,
    });
    expect(initialErrStatus.gen).toBeNull();
    expect(initialErrStatus.tone).toBe('red');
    expect(initialErrStatus.label).toBe('连接失败');

    const loadingStatus = resolveHeaderStatus(liveCtx, {
      updatedAt: 0,
      source: 'live',
      error: null,
      isFetching: true,
      onRefresh: finalsRefresh,
    });
    expect(loadingStatus.gen).toBeNull();
    expect(loadingStatus.tone).toBe('blue');
    expect(loadingStatus.label).toBe('连接中…');
  });
});
