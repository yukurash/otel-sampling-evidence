#!/usr/bin/env node
// 区間推定。
//
//   node scripts/bootstrap.mjs --run A [--iters 10000]
//
// 主はクラスタブートストラップ。ブロック（＝連続する5回の注入）を単位に
// 復元抽出し、抽出されたブロックに属するインシデントを全部集めて割合を
// 計算し直す。これを1万回まわしてパーセンタイルを取る。
//
// 参考値として Wilson score も併記する。Wilson は「インシデントが独立同分布」
// を仮定した値で、実際には隣接する注入は相関する（同じ負荷、同じブロック、
// 同じ時間帯）。**ブートストラップの区間が Wilson より広く出ること自体**が、
// その相関の大きさを示している。
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./lib/env.mjs";
import { PRED } from "./lib/predict.mjs";

const args = process.argv.slice(2);
const get = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const runKey = get("--run", "A");
const ITERS = Number(get("--iters", 10000));

const data = JSON.parse(readFileSync(resolve(REPO_ROOT, "results", `judged-${runKey}.json`), "utf8"));
const CONDITIONS = data.conditions;
const fault = data.rows.filter((r) => r.kind === "fault");

// 決定論的な乱数（同じ台帳からは同じ区間が出る）
let seed = 20260723;
const rnd = () => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};

function wilson(x, n, z = 1.959963985) {
  if (!n) return [null, null];
  const p = x / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const s = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [(c - s) / d, (c + s) / d];
}

/**
 * @param rows      対象インシデント（分母に入るものだけ）
 * @param numerator 分子かどうかを返す述語
 */
function clusterBootstrap(rows, numerator) {
  const blocks = new Map();
  for (const r of rows) {
    if (!blocks.has(r.block)) blocks.set(r.block, []);
    blocks.get(r.block).push(r);
  }
  const keys = [...blocks.keys()];
  if (!keys.length) return { point: null, lo: null, hi: null, n: 0, nBlocks: 0 };

  const point = rows.filter(numerator).length / rows.length;
  const samples = [];
  for (let it = 0; it < ITERS; it++) {
    let num = 0;
    let den = 0;
    for (let b = 0; b < keys.length; b++) {
      const picked = blocks.get(keys[Math.floor(rnd() * keys.length)]);
      for (const r of picked) {
        den++;
        if (numerator(r)) num++;
      }
    }
    if (den) samples.push(num / den);
  }
  samples.sort((a, b) => a - b);
  const q = (f) => samples[Math.min(samples.length - 1, Math.floor(f * samples.length))];
  return {
    point,
    lo: q(0.025),
    hi: q(0.975),
    n: rows.length,
    nBlocks: keys.length,
    wilson: wilson(rows.filter(numerator).length, rows.length),
  };
}

// 各指標の「分母」「分子」「予測式」の定義。evidence/definitions.md と対応している。
//
// 予測は2つ出す。
//   predByMedian    … k の中央値1つを式に入れた値。手計算でやるならこれ
//   predByIncident  … インシデントごとの k で計算して平均した値。こちらが正しい期待値
// この2つがズレる分だけ、「代表値で計算する」やり方が間違っているということになる。
//
// FER は「誤った主張が成立してしまう確率」なので、
//   対照が全部消える (1-p)^m だけでなく、**エラー側の証拠が生き残る**ことも要る。
//   証拠が全部消えたら人は「見えない」と気づくだけで、誤った断定はしない。
//   だから FER_pred = (1-(1-p)^k) × (1-p)^m。
const METRICS = {
  "ESR(E1)": {
    denom: (r) => r.k.e1 >= 1,
    num: (c) => (r) => r.cond[c].e1,
    kOf: (r) => r.k.e1,
    mOf: () => 0,
  },
  "ESR(E3)": {
    denom: (r) => r.k.e3 >= 1 && r.k.m3 >= 1,
    num: (c) => (r) => r.cond[c].e3,
    kOf: (r) => r.k.e3,
    mOf: (r) => r.k.m3,
  },
  "FER(E2)": {
    denom: (r) => r.k.e2_err >= 1 && r.k.m2 >= 1,
    num: (c) => (r) => r.cond[c].e2_claim,
    kOf: (r) => r.k.e2_err,
    mOf: (r) => r.k.m2,
  },
  "FER(E3)": {
    denom: (r) => r.k.e3 >= 1 && r.k.m3 >= 1,
    num: (c) => (r) => r.cond[c].e3_err_alive && !r.cond[c].e3_ctrl_alive,
    kOf: (r) => r.k.e3,
    mOf: (r) => r.k.m3,
  },
};
for (const [name, m] of Object.entries(METRICS)) m.pred = PRED[name];

const P_OF = { A: 1.0, p50: 0.5, p25: 0.25, p10: 0.1, p05: 0.05, p01: 0.01, tail: null };
const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
};

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

const out = { run: runKey, iters: ITERS, metrics: {} };
for (const [name, m] of Object.entries(METRICS)) {
  const rows = fault.filter(m.denom);
  const kMed = median(rows.map(m.kOf));
  const mMed = median(rows.map(m.mOf));
  out.metrics[name] = {
    n: rows.length,
    kMedian: kMed,
    mMedian: mMed,
    kValues: rows.map(m.kOf),
    mValues: rows.map(m.mOf),
    byCondition: {},
  };
  for (const c of CONDITIONS) {
    const r = clusterBootstrap(rows, m.num(c));
    const p = P_OF[c];
    out.metrics[name].byCondition[c] = {
      ...r,
      predByMedian: p == null ? null : m.pred(p, kMed, mMed),
      predByIncident: p == null ? null : mean(rows.map((row) => m.pred(p, m.kOf(row), m.mOf(row)))),
    };
  }
}

writeFileSync(
  resolve(REPO_ROOT, "results", `ci-${runKey}.json`),
  JSON.stringify(out, null, 2)
);

const f = (x) => (x == null ? "  -  " : (100 * x).toFixed(1).padStart(5));
for (const [name, m] of Object.entries(out.metrics)) {
  console.log(`\n=== ${name}  n=${m.n}  k(中央値)=${m.kMedian}  m(中央値)=${m.mMedian} ===`);
  console.log(`条件      実測    ブートストラップ95%CI   Wilson(参考)      中央値で予測  区間ごとに予測`);
  for (const c of CONDITIONS) {
    const r = m.byCondition[c];
    console.log(
      `${c.padEnd(8)} ${f(r.point)}%   [${f(r.lo)}, ${f(r.hi)}]     ` +
      `[${f(r.wilson?.[0])}, ${f(r.wilson?.[1])}]     ${f(r.predByMedian)}%       ${f(r.predByIncident)}%`
    );
  }
}
console.log(`\n書き出し: results/ci-${runKey}.json`);
