#!/usr/bin/env node
// 台帳の中身を覗く道具。証拠セットの条文を実属性キーで書くために使った。
//
//   node scripts/probe.mjs                       サービス×span名×status の集計
//   node scripts/probe.mjs --service payment     そのサービスの span を1本ダンプ
//   node scripts/probe.mjs --attr demo.product.id  その属性を持つ span を集計
import { resolve } from "node:path";
import { readSpans } from "./lib/ledger.mjs";
import { loadEnv } from "./lib/env.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const get = (f) => (args.includes(f) ? args[args.indexOf(f) + 1] : null);
const path = resolve(env.LEDGER_DIR, get("--file") || "ingress.jsonl");
const svcFilter = get("--service");
const attrFilter = get("--attr");
const since = Number(get("--since-min") || 0);
const cutoff = since ? Date.now() * 1e6 - since * 60 * 1e9 : 0;

const counts = new Map();
const attrVals = new Map();
let dumped = 0;
let total = 0;

for await (const s of readSpans(path)) {
  if (cutoff && s.startNs < cutoff) continue;
  total++;
  if (svcFilter && s.service !== svcFilter) continue;
  const key = `${s.service} | ${s.name} | status=${s.statusCode}`;
  counts.set(key, (counts.get(key) || 0) + 1);

  if (attrFilter && s.attrs[attrFilter] !== undefined) {
    const v = String(s.attrs[attrFilter]);
    const k = `${v} | status=${s.statusCode}`;
    attrVals.set(k, (attrVals.get(k) || 0) + 1);
  }
  if (svcFilter && dumped < 2) {
    dumped++;
    console.log("--- span dump ---");
    console.log(JSON.stringify({ ...s, attrs: s.attrs }, null, 2).slice(0, 2000));
  }
}

console.log(`\n=== ${path} (total spans: ${total}) ===`);
const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
for (const [k, v] of sorted.slice(0, 40)) console.log(String(v).padStart(6), k);

if (attrFilter) {
  console.log(`\n=== attr ${attrFilter} ===`);
  for (const [k, v] of [...attrVals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30)) {
    console.log(String(v).padStart(6), k);
  }
}
