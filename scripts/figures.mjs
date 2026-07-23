#!/usr/bin/env node
// 記事に載せる図表のデータを作る。
//
//   node scripts/figures.mjs
//
// 出す図の主役は ESR-vs-p 曲線。
//   **実線 = k から計算した予測、点 = 実測**。この2つを図の中で厳密に
//   区別する（混ぜたら、この記事は自分の主張を自分で壊すことになる）。
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./lib/env.mjs";
import { predictByIncident } from "./lib/predict.mjs";

const P_OF = { A: 1.0, p50: 0.5, p25: 0.25, p10: 0.1, p05: 0.05, p01: 0.01 };
const load = (f) => (existsSync(resolve(REPO_ROOT, "results", f)) ? JSON.parse(readFileSync(resolve(REPO_ROOT, "results", f), "utf8")) : null);

const out = { generatedAt: new Date().toISOString(), figures: {} };

// ── 図1: ESR-vs-p 曲線（実測点 + k からの予測曲線）─────────────
const curve = { measured: {}, predicted: {}, tail: {}, kMedian: {}, mMedian: {} };
for (const runKey of ["A", "B"]) {
  const ci = load(`ci-${runKey}.json`);
  if (!ci) continue;
  for (const [name, m] of Object.entries(ci.metrics)) {
    if (m.n === 0) continue;
    // 同じ指標が両方のランで出るので、ランで名前を分ける。
    // ESR(E1) は run A（決済100%失敗）と run B（75%失敗）で条件が違う。
    const key = `${name}@${runKey}`;
    curve.kMedian[key] = m.kMedian;
    curve.measured[key] = Object.entries(m.byCondition)
      .filter(([c]) => c in P_OF)
      .map(([c, r]) => ({ p: P_OF[c] * 100, value: r.point, lo: r.lo, hi: r.hi, n: r.n }))
      .sort((a, b) => a.p - b.p);
    // 予測曲線は 0.5% 刻みで滑らかに引く。
    // 代表値の k を1つ入れるのではなく、**インシデントごとの k / m で計算して平均**する。
    curve.mMedian[key] = m.mMedian;
    curve.predicted[key] = [];
    for (let pct = 0.5; pct <= 100; pct += 0.5) {
      const p = pct / 100;
      curve.predicted[key].push({
        p: pct,
        value: predictByIncident(name, p, m.kValues, m.mValues),
      });
    }
    const t = m.byCondition.tail;
    if (t) curve.tail[key] = { value: t.point, lo: t.lo, hi: t.hi };
  }
}
out.figures.esrCurve = curve;

// ── 図2: k / m の分布 ────────────────────────────────────────────
const dist = {};
for (const runKey of ["A", "B"]) {
  const j = load(`judged-${runKey}.json`);
  if (!j) continue;
  const fault = j.rows.filter((r) => r.kind === "fault");
  dist[runKey] = {
    e1: fault.map((r) => r.k.e1),
    e2_err: fault.map((r) => r.k.e2_err),
    m2: fault.map((r) => r.k.m2),
    e3: fault.map((r) => r.k.e3),
    m3: fault.map((r) => r.k.m3),
  };
}
out.figures.kDistribution = dist;

// ── 表: 条件ごとの生存トレース数（サンプラが効いていることの実測）──
const survival = {};
for (const runKey of ["A", "B"]) {
  const j = load(`judged-${runKey}.json`);
  if (!j) continue;
  const fault = j.rows.filter((r) => r.kind === "fault");
  survival[runKey] = {};
  for (const c of j.conditions) {
    const tot = fault.reduce((a, r) => a + r.traces, 0);
    const alive = fault.reduce((a, r) => a + r.cond[c].survivingTraces, 0);
    survival[runKey][c] = { traces: tot, survived: alive, ratio: tot ? alive / tot : null };
  }
}
out.figures.traceSurvival = survival;

// ── 表: ノイズ区間（障害なし）での偽陽性 ─────────────────────────
const noise = {};
for (const runKey of ["A", "B"]) {
  const j = load(`judged-${runKey}.json`);
  if (!j) continue;
  const rows = j.rows.filter((r) => r.kind === "noise");
  noise[runKey] = {
    incidents: rows.length,
    e1: rows.reduce((a, r) => a + r.k.e1, 0),
    e2_err: rows.reduce((a, r) => a + r.k.e2_err, 0),
    e3: rows.reduce((a, r) => a + r.k.e3, 0),
  };
}
out.figures.noiseFloor = noise;

// ── 表: Splunk 側の削減率 ────────────────────────────────────────
const org = load("orgmetrics.json");
if (org) {
  const table = {};
  const base = org.A;
  for (const [label, o] of Object.entries(org)) {
    table[label] = {};
    for (const [m, r] of Object.entries(o.metrics)) {
      const b = base?.metrics?.[m]?.sum;
      table[label][m] = { sum: r.sum, reductionVsA: b ? 1 - r.sum / b : null };
    }
  }
  out.figures.splunkReduction = table;
}

writeFileSync(resolve(REPO_ROOT, "results", "figures.json"), JSON.stringify(out, null, 2));

console.log("=== 図1: ESR-vs-p（実測 / k予測）===");
for (const [name, pts] of Object.entries(curve.measured)) {
  console.log(`\n${name}  k(中央値)=${curve.kMedian[name]}`);
  for (const pt of pts) {
    const pred = curve.predicted[name].find((x) => Math.abs(x.p - pt.p) < 0.3);
    console.log(
      `  p=${String(pt.p).padStart(5)}%  実測 ${(100 * pt.value).toFixed(1).padStart(5)}%` +
      ` [${(100 * pt.lo).toFixed(1)}, ${(100 * pt.hi).toFixed(1)}]  予測 ${pred ? (100 * pred.value).toFixed(1) : "-"}%`
    );
  }
  if (curve.tail[name]) console.log(`  tail_sampling  実測 ${(100 * curve.tail[name].value).toFixed(1)}%`);
}
console.log("\n書き出し: results/figures.json");
