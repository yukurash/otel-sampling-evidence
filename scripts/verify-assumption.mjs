#!/usr/bin/env node
// 判定の前提を検算する。
//
//   node scripts/verify-assumption.mjs [--cond p10] [--minutes 5]
//
// judge.mjs は出口台帳を「生き残った traceId の集合」として読んでいる。
// これは「サンプラの判断はトレース単位で一貫している（1本のトレースは
// 丸ごと残るか丸ごと消えるか）」という前提の上に立っている。
// 前提が崩れていれば ESR は過大評価になるので、実データで確かめる。
//
// 見るのは2つ。
//   1. 出口に現れたトレースの span 数が、入口の span 数と一致するか
//   2. 入口の span 数に対する出口の生存率が、狙ったサンプリング率に乗るか
import { resolve } from "node:path";
import { readSpans } from "./lib/ledger.mjs";
import { loadEnv } from "./lib/env.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const get = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const cond = get("--cond", "p10");
const minutes = Number(get("--minutes", 5));

// 直近 N 分だけを見る（台帳の末尾は書き込み中なので少し手前で切る）
const nowNs = Date.now() * 1e6;
const hi = nowNs - 60 * 1e9;
const lo = hi - minutes * 60 * 1e9;

const count = async (file) => {
  const m = new Map();
  for await (const s of readSpans(resolve(env.LEDGER_DIR, file))) {
    if (s.startNs < lo || s.startNs > hi) continue;
    m.set(s.traceId, (m.get(s.traceId) || 0) + 1);
  }
  return m;
};

const ingress = await count("ingress.jsonl");
const egress = await count(`egress_${cond}.jsonl`);

let same = 0;
let fewer = 0;
let more = 0;
let missingInIngress = 0;
const examples = [];
for (const [id, n] of egress) {
  const i = ingress.get(id);
  if (i === undefined) {
    missingInIngress++;
    continue;
  }
  if (n === i) same++;
  else if (n < i) {
    fewer++;
    if (examples.length < 5) examples.push({ id: id.slice(0, 12), ingress: i, egress: n });
  } else more++;
}

const ingressSpans = [...ingress.values()].reduce((a, b) => a + b, 0);
const egressSpans = [...egress.values()].reduce((a, b) => a + b, 0);

console.log(`=== 前提の検算: 条件 ${cond} / 直近 ${minutes} 分 ===`);
console.log(`入口: ${ingress.size} traces / ${ingressSpans} spans`);
console.log(`出口: ${egress.size} traces / ${egressSpans} spans`);
console.log(`\n出口に現れたトレースの span 数`);
console.log(`  入口と一致        : ${same}`);
console.log(`  入口より少ない    : ${fewer}   ← 前提が崩れている分`);
console.log(`  入口より多い      : ${more}   ← 通常ありえない`);
console.log(`  入口に無い        : ${missingInIngress}   ← 台帳の書き込みタイミング差`);
if (examples.length) {
  console.log(`\n  例:`);
  for (const e of examples) console.log(`    ${e.id}  入口 ${e.ingress} spans → 出口 ${e.egress} spans`);
}
console.log(`\nトレース単位の生存率: ${((100 * egress.size) / ingress.size).toFixed(2)}%`);
console.log(`span 単位の生存率    : ${((100 * egressSpans) / ingressSpans).toFixed(2)}%`);
console.log(`  → この2つが近いほど「トレース単位で一貫している」ことの裏付けになる`);
