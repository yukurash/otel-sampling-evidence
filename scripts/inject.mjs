#!/usr/bin/env node
// 障害の注入ドライバ。
//
//   node scripts/inject.mjs --run A --incidents 40
//   node scripts/inject.mjs --calibrate            5分の予行（k の分布を見る用）
//   node scripts/inject.mjs --reset
//
// 1インシデント = 「障害フラグを ON にして一定時間traffic を流し、OFF に戻す」1回。
// レビューで「60秒ウィンドウを連続で切り出すのは独立試行ではない」と指摘された
// ので、ウィンドウではなく**注入イベント1回**を単位にしている。
// ON と OFF の間にクールダウンを挟み、locust のセッションと Collector の
// バッファを落ち着かせる（これでも完全な独立にはならない。記事に明記する）。
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { loadEnv, REPO_ROOT } from "./lib/env.mjs";
import { checkout, viewProduct, someOtherProduct, rate, FAILING_PRODUCT } from "./lib/traffic.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const get = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const has = (f) => args.includes(f);

// ── 走らせ方の定義 ───────────────────────────────────────────────
// traffic のレートは「証拠が何本のトレースに散るか（k / m）」を直接決める。
// ここを握れることがこの実験の肝で、レートの決め方は Phase 2 で実測して決めた。
const RUNS = {
  // E1 単一トレース型 + E3 不在証明型（対照が多い側）
  A: {
    flags: { paymentFailure: "100%", productCatalogFailure: "on" },
    traffic: { checkout: 4, viewFailing: 4, viewOther: 12 },
    note: "E1(payment 100%) + E3(product-catalog 特定商品のみ)",
  },
  // E2 不在証明型（対照が少ない側）。75% なので成功する charge が少しだけ残る
  B: {
    flags: { paymentFailure: "75%" },
    traffic: { checkout: 8, viewFailing: 0, viewOther: 6 },
    note: "E2(payment 75%: 成功が少数だけ残る＝不在証明が偽になりうる)",
  },
};

const setFlag = (name, variant) =>
  execFileSync("node", [resolve(REPO_ROOT, "scripts/set-flag.mjs"), name, variant], {
    stdio: "pipe",
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function drive(t, ms) {
  await Promise.all([
    rate(t.checkout, ms, () => checkout(someOtherProduct())),
    rate(t.viewFailing, ms, () => viewProduct(FAILING_PRODUCT)),
    rate(t.viewOther, ms, () => viewProduct(someOtherProduct())),
  ]);
}

if (has("--reset")) {
  execFileSync("node", [resolve(REPO_ROOT, "scripts/set-flag.mjs"), "--reset"], { stdio: "inherit" });
  process.exit(0);
}

// ── 予行: k の分布を見るために、障害ONのまま一定時間流すだけ ────────
if (has("--calibrate")) {
  const runKey = get("--run", "A");
  const run = RUNS[runKey];
  const minutes = Number(get("--minutes", 5));
  console.log(`calibrate: run ${runKey} を ${minutes} 分。traffic=${JSON.stringify(run.traffic)}`);
  for (const [k, v] of Object.entries(run.flags)) setFlag(k, v);
  await sleep(4000);
  const start = Date.now();
  await drive(run.traffic, minutes * 60000);
  const end = Date.now();
  execFileSync("node", [resolve(REPO_ROOT, "scripts/set-flag.mjs"), "--reset"], { stdio: "pipe" });
  mkdirSync(resolve(REPO_ROOT, "results"), { recursive: true });
  writeFileSync(
    resolve(REPO_ROOT, "results", `calibration-${runKey}.json`),
    JSON.stringify({ run: runKey, traffic: run.traffic, startMs: start, endMs: end }, null, 2)
  );
  console.log(`done. window = ${new Date(start).toISOString()} .. ${new Date(end).toISOString()}`);
  process.exit(0);
}

// ── 本計測 ──────────────────────────────────────────────────────
const runKey = get("--run", "A");
const run = RUNS[runKey];
if (!run) {
  console.error(`unknown run: ${runKey} (A|B)`);
  process.exit(2);
}
const incidents = Number(get("--incidents", 40));
const onSec = Number(get("--on", 45));
const offSec = Number(get("--off", 30));
const noise = Number(get("--noise", 4)); // 障害なしの対照。判定スクリプトの偽陽性チェック
const perBlock = Number(get("--per-block", 5));

mkdirSync(resolve(REPO_ROOT, "results"), { recursive: true });
const out = resolve(REPO_ROOT, "results", `injections-${runKey}.jsonl`);
writeFileSync(out, "");

const total = noise + incidents;
console.log(`run ${runKey}: ${run.note}`);
console.log(`noise ${noise} + fault ${incidents} incidents, on=${onSec}s off=${offSec}s`);
console.log(`推定所要: ${(((onSec + offSec + 5) * total) / 60).toFixed(1)} 分`);

for (let i = 0; i < total; i++) {
  const isNoise = i < noise;
  const idx = isNoise ? i : i - noise;
  const block = isNoise ? -1 : Math.floor(idx / perBlock);

  if (!isNoise) for (const [k, v] of Object.entries(run.flags)) setFlag(k, v);
  await sleep(4000); // flagd への伝播とサービス側のキャッシュ更新を待つ

  const startMs = Date.now();
  await drive(run.traffic, onSec * 1000);
  const endMs = Date.now();

  execFileSync("node", [resolve(REPO_ROOT, "scripts/set-flag.mjs"), "--reset"], { stdio: "pipe" });
  appendFileSync(
    out,
    JSON.stringify({
      run: runKey,
      idx,
      kind: isNoise ? "noise" : "fault",
      block,
      startMs,
      endMs,
      flags: isNoise ? {} : run.flags,
    }) + "\n"
  );
  const tag = isNoise ? "noise" : `#${idx} blk${block}`;
  console.log(
    `[${new Date().toISOString().slice(11, 19)}] ${tag} done (${((endMs - startMs) / 1000).toFixed(0)}s) ${i + 1}/${total}`
  );

  // クールダウン。ここでも軽く traffic を流して、障害区間だけ無音にならないようにする
  await drive({ checkout: 1, viewFailing: 0, viewOther: 3 }, offSec * 1000);
}

console.log(`\n書き出し: ${out}`);
