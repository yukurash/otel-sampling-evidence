#!/usr/bin/env node
// Phase 4: Splunk APM 側の壊れ方を見るための逐次ラン。
//
//   node scripts/splunk-run.mjs --cond A --minutes 15
//
// 本計測（並列7条件）は台帳の中だけで完結するが、Tag Spotlight から
// tag の値が消えることや、送信側と課金側の削減率の乖離は Splunk に
// 実際に送らないと見えない。7条件を同時に送ると APM 側で同じトレースが
// 7重になるので、ここでは条件を1つずつ切り替えて送る。
import { execFileSync } from "node:child_process";
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnv, REPO_ROOT } from "./lib/env.mjs";
import { checkout, viewProduct, someOtherProduct, rate, FAILING_PRODUCT } from "./lib/traffic.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const get = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const cond = get("--cond", "A");
const minutes = Number(get("--minutes", 15));

const EXTRAS = {
  A: "collector/extras-splunk-A.yml",
  p10: "collector/extras-splunk-p10.yml",
  tail: "collector/extras-splunk-tail.yml",
  "p10-after": "collector/extras-splunk-p10-after.yml",
};
if (!EXTRAS[cond]) {
  console.error(`--cond は A | p10 | p10-after | tail`);
  process.exit(2);
}

const node = (a) => execFileSync("node", a.map(String), { stdio: "pipe", cwd: REPO_ROOT }).toString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log(`条件 ${cond} で ${minutes} 分。Collector を差し替えます。`);
execFileSync("node", [resolve(REPO_ROOT, "scripts/stack.mjs"), "reload", "--extras", EXTRAS[cond]], {
  stdio: "inherit",
  cwd: REPO_ROOT,
});
await sleep(20000); // Collector の起動と APM への疎通を待つ

// 本計測と同じ障害を入れる（証拠になる span を Splunk 側にも出すため）
node([resolve(REPO_ROOT, "scripts/set-flag.mjs"), "paymentFailure", "100%"]);
node([resolve(REPO_ROOT, "scripts/set-flag.mjs"), "productCatalogFailure", "on"]);
await sleep(5000);

const startMs = Date.now();
console.log(`計測開始 ${new Date(startMs).toISOString()}`);
await Promise.all([
  rate(4, minutes * 60000, () => checkout(someOtherProduct())),
  rate(4, minutes * 60000, () => viewProduct(FAILING_PRODUCT)),
  rate(12, minutes * 60000, () => viewProduct(someOtherProduct())),
]);
const endMs = Date.now();
node([resolve(REPO_ROOT, "scripts/set-flag.mjs"), "--reset"]);
console.log(`計測終了 ${new Date(endMs).toISOString()}`);

mkdirSync(resolve(REPO_ROOT, "results"), { recursive: true });
const p = resolve(REPO_ROOT, "results", "splunk-windows.json");
const all = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : {};
all[cond] = { cond, startMs, endMs, minutes };
writeFileSync(p, JSON.stringify(all, null, 2));

// org メトリクスは集計が追いつくまで少し待ってから取る
console.log("org メトリクスの集計を待って 90 秒...");
await sleep(90000);
execFileSync(
  "node",
  [resolve(REPO_ROOT, "scripts/splunk-orgmetrics.mjs"), "--start", String(startMs), "--stop", String(endMs), "--label", cond],
  { stdio: "inherit", cwd: REPO_ROOT }
);

console.log(`\n条件 ${cond} 完了。Splunk UI で見る窓: ${new Date(startMs).toISOString()} .. ${new Date(endMs).toISOString()}`);
