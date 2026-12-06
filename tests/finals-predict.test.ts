import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { buildFinalsTeams } from '../src/shared/finals.ts';
import {
  buildFinalsPredictionModel,
  buildFinalsScoreCurve,
  buildLearningTrend,
  fmtProb,
  MIN_GRADED_TEAMS,
  predictFinalsTeam,
} from '../src/shared/finals-predict.ts';
import { FinalsChartsPanel } from '../src/web/components/FinalsChartsPanel.tsx';
import type { FinalsRow } from '../src/shared/types.ts';

function makeRows(specs: { gid?: number; hack: number; rawLearn?: number }[]): FinalsRow[] {
  const rows: FinalsRow[] = specs.map((s, idx) => {
    const gid = s.gid ?? idx + 1;
    const learningScore = s.rawLearn && s.rawLearn > 0 ? Math.round(s.rawLearn * 0.4 * 10) / 10 : 0;
    const totalScore = Math.round((learningScore + s.hack) * 10) / 10;
    return {
      rank: 1,
      groupId: gid,
      groupName: `队${gid}`,
      schoolNames: ['测试大学'],
      totalScore,
      learningScore,
      hackathonScore: s.hack,
      performanceRaw: s.hack > 0 ? '70' : null,
      performanceScore: s.hack > 0 ? 70 : null,
      promptRaw: s.hack > 0 ? '50' : null,
      promptScore: s.hack > 0 ? 50 : null,
    };
  });
  rows.sort((a, b) => b.totalScore - a.totalScore || a.groupId - b.groupId);
  let curRank = 0;
  rows.forEach((r, idx) => {
    if (idx === 0 || Math.abs(rows[idx - 1]!.totalScore - r.totalScore) > 1e-9) curRank = idx + 1;
    r.rank = curRank;
  });
  return rows;
}

describe('finals Top-K promotion probability prediction', () => {
  test('fmtProb handles boundaries, extreme probabilities, and mid values', () => {
    expect(fmtProb(0)).toBe('0%');
    expect(fmtProb(-0.1)).toBe('0%');
    expect(fmtProb(Number.NaN)).toBe('0%');
    expect(fmtProb(1)).toBe('100%');
    expect(fmtProb(1.2)).toBe('100%');
    expect(fmtProb(0.0004)).toBe('<0.1%');
    expect(fmtProb(0.9996)).toBe('>99.9%');
    expect(fmtProb(0.4634)).toBe('46.3%');
  });

  test('returns insufficient status when <20 teams or <5 graded teams', () => {
    const tooFewTeams = buildFinalsTeams(
      makeRows(Array.from({ length: 19 }, (_, i) => ({ hack: 50, rawLearn: 90 - (i % 5) }))),
    );
    const m1 = buildFinalsPredictionModel(tooFewTeams, 20);
    expect(m1.status).toBe('insufficient');
    expect(predictFinalsTeam(m1, tooFewTeams[0]!)).toBeNull();

    const tooFewGraded = buildFinalsTeams(
      makeRows(
        Array.from({ length: 24 }, (_, i) => ({
          hack: 60 - i,
          rawLearn: i < MIN_GRADED_TEAMS - 1 ? 88 : 0,
        })),
      ),
    );
    const m2 = buildFinalsPredictionModel(tooFewGraded, 20);
    expect(m2.status).toBe('insufficient');
    expect(m2.gradedCount).toBe(MIN_GRADED_TEAMS - 1);
    expect(predictFinalsTeam(m2, tooFewGraded[0]!)).toBeNull();
  });

  test('handles finalized status including exact tie spanning cutoff rank #20/#21', () => {
    const specs = [
      ...Array.from({ length: 19 }, () => ({ hack: 60, rawLearn: 90 })), // 96.0
      { gid: 20, hack: 50, rawLearn: 85 }, // 84.0 (#20 tie)
      { gid: 21, hack: 52, rawLearn: 80 }, // 84.0 (#20 tie)
      ...Array.from({ length: 4 }, (_, i) => ({ gid: 30 + i, hack: 40, rawLearn: 80 })), // 72.0
    ];
    const teams = buildFinalsTeams(makeRows(specs));
    const model = buildFinalsPredictionModel(teams, 20);
    expect(model.status).toBe('finalized');
    expect(model.cutoffMedian).toBe(84);
    expect(model.cutoffP10).toBe(84);
    expect(model.cutoffP90).toBe(84);

    const tied20 = teams.find((t) => t.groupId === 20)!;
    const pTied = predictFinalsTeam(model, tied20)!;
    expect(pTied.status).toBe('finalized');
    expect(pTied.probTopK).toBe(1);
    expect(pTied.probStrictTopK).toBe(0);
    expect(pTied.expectedRank).toBe(20);
    expect(pTied.fixedAbove).toBe(19);
    expect(pTied.fixedTied).toBe(1);
    expect(pTied.contenders).toEqual([]);

    const top1 = teams[0]!;
    expect(predictFinalsTeam(model, top1)).toMatchObject({
      probTopK: 1,
      probStrictTopK: 1,
      expectedRank: 1,
    });

    const outTeam = teams.find((t) => t.groupId === 30)!;
    expect(predictFinalsTeam(model, outTeam)).toMatchObject({
      probTopK: 0,
      probStrictTopK: 0,
      expectedRank: 22,
    });
  });

  test('computes exact DP metrics for graded teams and contender threats', () => {
    // 10 graded teams (mean raw 90, std > 0), 15 ungraded teams -> 25 total
    // Graded above target (tot > 82.9): 5 teams
    // Target graded team: hack=46.5, raw=91 -> tot=82.9
    // Ungraded contenders: 8 certain beats (hack=60, need=57.25) + 12 tossups (hack=51, need=79.75) + 5 unreachable (hack=30)
    const specs = [
      ...Array.from({ length: 5 }, (_, i) => ({ gid: i + 1, hack: 60, rawLearn: 90 + (i % 3) })),
      { gid: 100, hack: 46.5, rawLearn: 91 }, // tot 82.9
      ...Array.from({ length: 4 }, (_, i) => ({ gid: 10 + i, hack: 20, rawLearn: 85 + i })), // low total graded
      ...Array.from({ length: 8 }, (_, i) => ({ gid: 20 + i, hack: 60, rawLearn: 0 })), // certain > 82.9
      ...Array.from({ length: 12 }, (_, i) => ({ gid: 40 + i, hack: 51, rawLearn: 0 })), // ~80-95% each > 82.9
      ...Array.from({ length: 5 }, (_, i) => ({ gid: 60 + i, hack: 30, rawLearn: 0 })), // impossible
    ];
    const teams = buildFinalsTeams(makeRows(specs));
    const model = buildFinalsPredictionModel(teams, 20);
    expect(model.status).toBe('ready');
    expect(model.cutoffP10!).toBeLessThanOrEqual(model.cutoffMedian!);
    expect(model.cutoffMedian!).toBeLessThanOrEqual(model.cutoffP90!);

    const target = teams.find((t) => t.groupId === 100)!;
    const pred = predictFinalsTeam(model, target)!;
    expect(pred).not.toBeNull();
    expect(pred.isGraded).toBe(true);
    expect(pred.fixedAbove).toBe(5);
    expect(pred.maxAllowedContenders).toBe(14); // 20 - 1 - 5
    expect(pred.contenders).toHaveLength(20); // 8 + 12 (excludes 5 unreachable hack=30)
    expect(pred.probStrictTopK).toBeLessThanOrEqual(pred.probTopK + 1e-12);
    expect(pred.probLow).toBeLessThanOrEqual(pred.probTopK + 1e-12);
    expect(pred.probTopK).toBeLessThanOrEqual(pred.probHigh + 1e-12);
    expect(pred.expectedRank).toBeGreaterThan(14);
    expect(pred.expectedRank).toBeLessThan(27);
    const distSum = pred.rankDist.reduce((s, x) => s + x.prob, 0);
    expect(distSum).toBeGreaterThan(0.95);
    expect(distSum).toBeLessThanOrEqual(1.0001);
  });

  test('computes marginal prediction and accurate needRawFor50 for ungraded teams', () => {
    const specs = [
      ...Array.from({ length: 12 }, (_, i) => ({ gid: i + 1, hack: 60 - i, rawLearn: 85 + (i % 7) })),
      ...Array.from({ length: 12 }, (_, i) => ({ gid: 20 + i, hack: 55 - i, rawLearn: 0 })),
      { gid: 200, hack: 50, rawLearn: 0 }, // borderline ungraded contender
      { gid: 201, hack: 10, rawLearn: 0 }, // unreachable ungraded team
    ];
    const teams = buildFinalsTeams(makeRows(specs));
    const model = buildFinalsPredictionModel(teams, 20);
    expect(model.status).toBe('ready');

    const borderline = teams.find((t) => t.groupId === 200)!;
    const pBorder = predictFinalsTeam(model, borderline)!;
    expect(pBorder.isGraded).toBe(false);
    expect(pBorder.probLow).toBeLessThanOrEqual(pBorder.probTopK + 1e-12);
    expect(pBorder.probTopK).toBeLessThanOrEqual(pBorder.probHigh + 1e-12);
    expect(pBorder.needRawFor50).not.toBeNull();
    expect(pBorder.needRawFor50!).toBeGreaterThan(0);
    expect(pBorder.needRawFor50!).toBeLessThanOrEqual(100);
    const distSum = pBorder.rankDist.reduce((s, x) => s + x.prob, 0);
    expect(distSum).toBeGreaterThan(0.92);
    expect(distSum).toBeLessThanOrEqual(1.0001);

    // Verify needRawFor50 threshold against fixed evaluation at s = needRawFor50 vs s - 1
    const passScore = borderline.hackathonScore + pBorder.needRawFor50! * 0.4;
    const atPass = {
      ...borderline,
      learningScore: pBorder.needRawFor50! * 0.4,
      learningRank: 99,
      learningRawEst: pBorder.needRawFor50!,
      totalScore: passScore,
    };
    const atBelow = {
      ...borderline,
      learningScore: (pBorder.needRawFor50! - 1) * 0.4,
      learningRank: 99,
      learningRawEst: pBorder.needRawFor50! - 1,
      totalScore: borderline.hackathonScore + (pBorder.needRawFor50! - 1) * 0.4,
    };
    expect(predictFinalsTeam(model, atPass)!.probTopK).toBeGreaterThanOrEqual(0.5);
    expect(predictFinalsTeam(model, atBelow)!.probTopK).toBeLessThan(0.5);

    const lowTeam = teams.find((t) => t.groupId === 201)!;
    const pLow = predictFinalsTeam(model, lowTeam)!;
    expect(pLow.probTopK).toBeLessThan(0.01);
    expect(pLow.needRawFor50).toBeNull();
  });

  test('runs 96-team model build + 10 team predictions under 100ms', () => {
    const specs = Array.from({ length: 96 }, (_, i) => ({
      gid: i + 1,
      hack: Math.max(0, 72 - i * 0.7),
      rawLearn: i < 39 ? 79 + (i % 20) : 0,
    }));
    const teams = buildFinalsTeams(makeRows(specs));

    const t0 = performance.now();
    const model = buildFinalsPredictionModel(teams, 20);
    for (let i = 0; i < 10; i++) {
      // Mix graded and ungraded teams
      const idx = i < 5 ? i * 7 : 40 + i * 5;
      predictFinalsTeam(model, teams[idx]!);
    }
    const elapsed = performance.now() - t0;

    expect(model.status).toBe('ready');
    expect(elapsed).toBeLessThan(100);
  });

  test('computes rawP10/rawMedian/rawP90, monotonic S-curve, and alphabetical learning trend', () => {
    const specs = [
      ...Array.from({ length: 12 }, (_, i) => ({ gid: i + 1, hack: 58 - i * 1.2, rawLearn: 80 + (i % 15) })),
      ...Array.from({ length: 14 }, (_, i) => ({ gid: 20 + i, hack: 56 - i * 1.1, rawLearn: 0 })),
    ];
    const teams = buildFinalsTeams(makeRows(specs));
    // Rename first 6 graded teams with mixed case to verify case-insensitive alphabetical ordering
    const names = ['zeta', 'Alpha', 'gamma', 'beta', 'Delta', 'epsilon'];
    const renamed = teams.map((t) => (t.groupId <= names.length ? { ...t, name: names[t.groupId - 1]! } : t));
    const model = buildFinalsPredictionModel(renamed, 20);

    expect(model.status).toBe('ready');
    expect(model.rawP10!).toBeLessThanOrEqual(model.rawMedian!);
    expect(model.rawMedian!).toBeLessThanOrEqual(model.rawP90!);

    const curve = buildFinalsScoreCurve(model);
    expect(curve.length).toBeGreaterThan(10);
    expect(curve[0]!.probTopK).toBeLessThan(0.1);
    expect(curve[curve.length - 1]!.probTopK).toBeGreaterThan(0.9);
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i]!.probTopK).toBeGreaterThanOrEqual(curve[i - 1]!.probTopK - 1e-12);
    }

    // Score curve returns [] when finalized or insufficient
    const finalizedTeams = buildFinalsTeams(
      Array.from({ length: 22 }, (_, i) => ({
        ...makeRows([{ gid: i + 1, hack: 50 + (i % 10), rawLearn: 85 + (i % 8) }])[0]!,
        rank: i + 1,
      })),
    );
    expect(buildFinalsScoreCurve(buildFinalsPredictionModel(finalizedTeams, 20))).toEqual([]);
    expect(buildFinalsScoreCurve(buildFinalsPredictionModel([], 20))).toEqual([]);
    expect(buildFinalsPredictionModel([], 20).rawP10).toBeNull();

    const trend = buildLearningTrend(renamed, 5);
    expect(trend).toHaveLength(12);
    const firstSixNames = trend.filter((pt) => pt.team.groupId <= 6).map((pt) => pt.team.name);
    expect(firstSixNames).toEqual(['Alpha', 'beta', 'Delta', 'epsilon', 'gamma', 'zeta']);
    expect(trend.every((pt) => pt.team.learningScore > 0)).toBe(true);
    // Check 5-team trailing rolling average at index 5 (0-based 4) and 6 (0-based 5)
    const avg5 = trend.slice(0, 5).reduce((s, x) => s + x.raw, 0) / 5;
    expect(trend[4]!.rollingAvg).toBe(Math.round(avg5 * 100) / 100);
    const avg5Next = trend.slice(1, 6).reduce((s, x) => s + x.raw, 0) / 5;
    expect(trend[5]!.rollingAvg).toBe(Math.round(avg5Next * 100) / 100);
  });

  test('renders FinalsChartsPanel via SSR cleanly for ready and insufficient models without NaN', () => {
    const specs = Array.from({ length: 26 }, (_, i) => ({
      gid: i + 1,
      hack: 60 - i * 1.1,
      rawLearn: i < 12 ? 82 + (i % 10) : 0,
    }));
    const teams = buildFinalsTeams(makeRows(specs));
    const model = buildFinalsPredictionModel(teams, 20);
    const html = renderToStaticMarkup(
      createElement(FinalsChartsPanel, { teams, province: '', prediction: model, onOpen: () => {} }),
    );
    expect(html).toContain('晋级概率 S 曲线');
    expect(html).toContain('终榜预期区间');
    expect(html).toContain('二维分布图');
    expect(html).toContain('学习原始分判分走势');
    expect(html).toContain('<svg');
    expect(html).not.toContain('NaN');

    const smallTeams = teams.slice(0, 3);
    const insuffModel = buildFinalsPredictionModel(smallTeams, 20);
    const insuffHtml = renderToStaticMarkup(
      createElement(FinalsChartsPanel, { teams: smallTeams, province: '', prediction: insuffModel, onOpen: () => {} }),
    );
    expect(insuffHtml).toContain('出分后解锁');
    expect(insuffHtml).toContain('二维分布图');
    expect(insuffHtml).not.toContain('NaN');
  });
});
