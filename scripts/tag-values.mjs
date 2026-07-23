#!/usr/bin/env node
// span tag の「値」がサンプリングでどう消えるかを数える。
//
//   node scripts/tag-values.mjs --ledger ledger-A --tag demo.product.id
//
// Splunk APM の Tag Spotlight は、indexed span tag ごとに作られる
// Troubleshooting MetricSet を裏側にしている。つまり Tag Spotlight に
// 並ぶ「値の一覧」は、その値を持つ span が届いているかどうかに直結する。
//
// ここで見たいのは2種類の壊れ方の区別。
//   行ごと消える  … その値を持つトレースが1本も残らない。**一覧から消える**
//   件数が減る    … 値は残るが本数だけ減る。割合を見ている分には気づける
// 前者は「その値の障害は無かったこと」になる。後者とは意味がまるで違う。
import { resolve } from "node:path";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { readSpans, readTraceIds } from "./lib/ledger.mjs";
import { REPO_ROOT } from "./lib/env.mjs";

const args = process.argv.slice(2);
const get = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const ledgerDir = resolve(REPO_ROOT, get("--ledger", "ledger-A"));
const TAGS = (get("--tag", "demo.product.id,http.method,rpc.method") || "").split(",");
const CONDITIONS = ["A", "p50", "p25", "p10", "p05", "p01", "tail"];

// --per-incident: 障害を注入した1区間（45秒）ごとに数える。
// 1時間ぶんをまとめて見ると、量の多い値は必ずどこかで生き残るので
// 「値が消える」はほとんど起きない。でもオンコールが実際に開くのは
// アラートが鳴った直後の短い窓であって、1時間の集計ではない。
const runKey = get("--run", null);
let incidents = null;
if (runKey) {
  const p = resolve(REPO_ROOT, "results", `injections-${runKey}.jsonl`);
  if (!existsSync(p)) {
    console.error(`注入の記録がない: ${p}`);
    process.exit(1);
  }
  incidents = readFileSync(p, "utf8").trim().split(/\r?\n/).filter(Boolean)
    .map((l) => JSON.parse(l)).filter((i) => i.kind === "fault");
}

const inWindow = (s, inc) => s.startNs >= inc.startMs * 1e6 && s.startNs <= inc.endMs * 1e6;

// 入口: タグ値 -> { spans, traceIds }（--run 指定時はインシデントごと）
const ingress = new Map();          // tag -> value -> {spans, traces}
const perIncident = incidents ? incidents.map(() => new Map()) : null; // [i] -> tag -> value -> Set(traceId)
for (const t of TAGS) ingress.set(t, new Map());
for await (const s of readSpans(resolve(ledgerDir, "ingress.jsonl"))) {
  for (const t of TAGS) {
    const v = s.attrs[t];
    if (v === undefined || v === null) continue;
    const key = String(v);
    const m = ingress.get(t);
    if (!m.has(key)) m.set(key, { spans: 0, traces: new Set() });
    const e = m.get(key);
    e.spans++;
    e.traces.add(s.traceId);

    if (incidents) {
      const idx = incidents.findIndex((inc) => inWindow(s, inc));
      if (idx >= 0) {
        const pm = perIncident[idx];
        if (!pm.has(t)) pm.set(t, new Map());
        const vm = pm.get(t);
        if (!vm.has(key)) vm.set(key, new Set());
        vm.get(key).add(s.traceId);
      }
    }
  }
}

const out = { ledger: ledgerDir, tags: {} };
console.log(`=== ${ledgerDir} ===`);

for (const t of TAGS) {
  const m = ingress.get(t);
  if (!m.size) {
    console.log(`\n${t}: 入口に無し`);
    continue;
  }
  out.tags[t] = { totalValues: m.size, byCondition: {} };
  console.log(`\n--- ${t}  値の種類: ${m.size} ---`);
  console.log(`条件     残った値  消えた値   span 残存率`);

  for (const c of CONDITIONS) {
    const alive = await readTraceIds(resolve(ledgerDir, `egress_${c}.jsonl`));
    let kept = 0;
    let lost = 0;
    let spansIn = 0;
    let spansOut = 0;
    const lostValues = [];
    for (const [v, e] of m) {
      spansIn += e.spans;
      const survivors = [...e.traces].filter((id) => alive.has(id)).length;
      // その値を持つトレースが1本も残らなければ「値ごと消えた」
      if (survivors === 0) {
        lost++;
        lostValues.push(v);
      } else {
        kept++;
        spansOut += Math.round((e.spans * survivors) / e.traces.size);
      }
    }
    out.tags[t].byCondition[c] = { kept, lost, lostValues, spansIn, spansOut };
    console.log(
      `${c.padEnd(8)} ${String(kept).padStart(6)}  ${String(lost).padStart(7)}   ` +
      `${((100 * spansOut) / spansIn).toFixed(1).padStart(6)}%` +
      (lost ? `   消えた値: ${lostValues.slice(0, 4).join(", ")}${lost > 4 ? " …" : ""}` : "")
    );
  }
}

// ── 障害区間ごとの集計 ──────────────────────────────────────────
if (incidents) {
  out.perIncident = {};
  const survivors = {};
  for (const c of CONDITIONS) survivors[c] = await readTraceIds(resolve(ledgerDir, `egress_${c}.jsonl`));

  for (const t of TAGS) {
    const rows = { byCondition: {} };
    for (const c of CONDITIONS) {
      const lostCounts = [];
      const totalCounts = [];
      for (const pm of perIncident) {
        const vm = pm.get(t);
        if (!vm || !vm.size) continue;
        let lost = 0;
        for (const [, traces] of vm) {
          if (![...traces].some((id) => survivors[c].has(id))) lost++;
        }
        lostCounts.push(lost);
        totalCounts.push(vm.size);
      }
      const sum = (xs) => xs.reduce((a, b) => a + b, 0);
      rows.byCondition[c] = {
        incidents: lostCounts.length,
        meanValuesPresent: totalCounts.length ? sum(totalCounts) / totalCounts.length : 0,
        meanValuesLost: lostCounts.length ? sum(lostCounts) / lostCounts.length : 0,
        lostRate: sum(totalCounts) ? sum(lostCounts) / sum(totalCounts) : 0,
      };
    }
    out.perIncident[t] = rows;
    console.log(`\n--- ${t} / 障害区間（45秒）ごと ---`);
    console.log(`条件     区間内の値の数  そのうち消えた  消失率`);
    for (const c of CONDITIONS) {
      const r = rows.byCondition[c];
      console.log(
        `${c.padEnd(8)} ${r.meanValuesPresent.toFixed(1).padStart(10)}  ` +
        `${r.meanValuesLost.toFixed(1).padStart(12)}  ${(100 * r.lostRate).toFixed(1).padStart(6)}%`
      );
    }
  }
}

mkdirSync(resolve(REPO_ROOT, "results"), { recursive: true });
const name = `tagvalues-${ledgerDir.split(/[\\/]/).pop()}.json`;
writeFileSync(resolve(REPO_ROOT, "results", name), JSON.stringify(out, null, 2));
console.log(`\n書き出し: results/${name}`);
