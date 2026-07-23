#!/usr/bin/env node
// 台帳を突き合わせて k / m / ESR / FER を出す。
//
//   node scripts/judge.mjs --run A
//   node scripts/judge.mjs --run A --window <startMs> <endMs>   予行用（1区間だけ）
//
// 考え方:
//   入口台帳（サンプラ前）で「証拠セットが成立しているか」と「証拠が何本の
//   トレースに散っているか（k / m）」を確定する。これが ground truth。
//   出口台帳（サンプラ後）は **生き残った traceId の集合**として読む。
//   probabilistic(proportional) も tail_sampling もトレース単位で一貫した
//   判断をするので、トレースが生きていればその span も生きている。
//   （この仮定は --verify-spans で実際に検算する）
import { writeFileSync, readFileSync, existsSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { readSpans, readTraceIds, buildTraces, hasAncestor } from "./lib/ledger.mjs";
import { loadEnv, REPO_ROOT } from "./lib/env.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const get = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const runKey = get("--run", "A");

export const CONDITIONS = ["A", "p50", "p25", "p10", "p05", "p01", "tail"];
export const P_OF = { A: 100, p50: 50, p25: 25, p10: 10, p05: 5, p01: 1, tail: null };

const FAILING_PRODUCT = "OLJCESPC7Z";

// ── span 述語（実際の台帳を見て確定した。span 名も属性キーも実測値） ──
const isChargeError = (s) => s.service === "payment" && s.name === "charge" && s.statusCode === 2;
const isChargeOk = (s) => s.service === "payment" && s.name === "charge" && s.statusCode !== 2;
const isCheckout = (s) => s.service === "checkout";
const isProductGet = (s) => s.service === "product-catalog" && s.name.includes("GetProduct");
const isFailingProductError = (s) =>
  isProductGet(s) && s.statusCode === 2 && s.attrs["demo.product.id"] === FAILING_PRODUCT;
const isOtherProductOk = (s) =>
  isProductGet(s) && s.statusCode !== 2 && s.attrs["demo.product.id"] &&
  s.attrs["demo.product.id"] !== FAILING_PRODUCT;

function loadIncidents() {
  if (args.includes("--window")) {
    const i = args.indexOf("--window");
    return [{ run: runKey, idx: 0, kind: "fault", block: 0, startMs: Number(args[i + 1]), endMs: Number(args[i + 2]) }];
  }
  const p = resolve(REPO_ROOT, "results", `injections-${runKey}.jsonl`);
  if (!existsSync(p)) {
    console.error(`注入の記録がない: ${p}`);
    process.exit(1);
  }
  return readFileSync(p, "utf8").trim().split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l));
}

const incidents = loadIncidents();
const lo = Math.min(...incidents.map((i) => i.startMs)) * 1e6;
const hi = Math.max(...incidents.map((i) => i.endMs)) * 1e6;

// ── 入口台帳を読み、トレース単位にまとめる ──────────────────────
// 60分回すと台帳は 1GB を超えるので、証拠に関係するサービスだけ残す。
// payment の charge から checkout の祖先までの鎖は payment / checkout の
// span だけを通るので、これを落としても祖先判定は壊れない。
const SERVICES = new Set(["payment", "checkout", "product-catalog"]);
const kept = [];
for await (const s of readSpans(resolve(env.LEDGER_DIR, "ingress.jsonl"))) {
  if (s.startNs >= lo && s.startNs <= hi && SERVICES.has(s.service)) kept.push(s);
}
const traces = buildTraces(kept);

// トレースは「最初の span の時刻」で1つのインシデントに割り当てる。
// ウィンドウ境界でトレースを割らないための措置。
const traceStart = new Map();
for (const [id, t] of traces) traceStart.set(id, Math.min(...t.spans.map((s) => s.startNs)));

const byIncident = incidents.map((inc) => ({ ...inc, traces: [] }));
for (const [id, t] of traces) {
  const ns = traceStart.get(id);
  const inc = byIncident.find((i) => ns >= i.startMs * 1e6 && ns <= i.endMs * 1e6);
  if (inc) inc.traces.push(t);
}

// ── 出口台帳: 生き残った traceId の集合 ──────────────────────────
const survivors = {};
for (const c of CONDITIONS) {
  survivors[c] = await readTraceIds(resolve(env.LEDGER_DIR, `egress_${c}.jsonl`));
}

// ── 証拠セットの評価 ─────────────────────────────────────────────
// 各要素条件を「その条件を満たすトレースの集合」として持つ。
// k = その集合の大きさ。生存は「集合と生存トレースの積が空でないか」。
function evidenceSets(inc) {
  const E = {};

  // E1 単一トレース型: charge が ERROR で、同じトレースの祖先に checkout がいる
  E.e1_root = inc.traces.filter((t) =>
    t.spans.some((s) => isChargeError(s) && hasAncestor(t, s, isCheckout))
  );

  // E2 不在証明型（対照が少ない側）: 成功している charge のトレース
  E.e2_err = inc.traces.filter((t) => t.spans.some(isChargeError));
  E.e2_ok = inc.traces.filter((t) => t.spans.some(isChargeOk));

  // E3 不在証明型（対照が多い側）: 壊れた商品の ERROR と、他商品の成功
  E.e3_err = inc.traces.filter((t) => t.spans.some(isFailingProductError));
  E.e3_ctrl = inc.traces.filter((t) => t.spans.some(isOtherProductOk));

  return E;
}

const alive = (set, c) => set.some((t) => survivors[c].has(t.id));

const rows = [];
for (const inc of byIncident) {
  const E = evidenceSets(inc);
  const row = {
    run: runKey,
    idx: inc.idx,
    kind: inc.kind,
    block: inc.block,
    traces: inc.traces.length,
    k: {
      e1: E.e1_root.length,
      e2_err: E.e2_err.length,
      m2: E.e2_ok.length, // 不在証明を偽にする「対照」の本数
      e3: E.e3_err.length,
      m3: E.e3_ctrl.length,
    },
    cond: {},
  };
  for (const c of CONDITIONS) {
    // E1: 証拠トレースが1本でも生き残れば成立
    const e1 = alive(E.e1_root, c);

    // E2: 「charge は全滅」という主張。
    //   成立 = ERROR が生き残り、かつ OK が1本も生き残らない
    //   ground truth で m2 >= 1 なら、この主張は**偽**。それが成立してしまったら偽証拠。
    const e2_err_alive = alive(E.e2_err, c);
    const e2_ok_alive = alive(E.e2_ok, c);
    const e2_claim = e2_err_alive && !e2_ok_alive;

    // E3: 「この商品だけが壊れている」という主張。
    //   成立 = 壊れた商品の ERROR が生き残り、かつ他商品の成功も生き残る
    const e3_err_alive = alive(E.e3_err, c);
    const e3_ctrl_alive = alive(E.e3_ctrl, c);

    row.cond[c] = {
      e1,
      e2_err_alive,
      e2_ok_alive,
      e2_claim,
      e3: e3_err_alive && e3_ctrl_alive,
      e3_err_alive,
      e3_ctrl_alive,
      survivingTraces: inc.traces.filter((t) => survivors[c].has(t.id)).length,
    };
  }
  rows.push(row);
}

mkdirSync(resolve(REPO_ROOT, "results"), { recursive: true });
const outPath = resolve(REPO_ROOT, "results", `judged-${runKey}.json`);
writeFileSync(outPath, JSON.stringify({ run: runKey, conditions: CONDITIONS, rows }, null, 2));

// ── 画面向けのざっくり要約 ───────────────────────────────────────
const fault = rows.filter((r) => r.kind === "fault");
const noise = rows.filter((r) => r.kind === "noise");
const med = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : 0;
};

console.log(`\n=== run ${runKey}: ${fault.length} incidents (+${noise.length} noise) ===`);
console.log(`k の中央値: e1=${med(fault.map((r) => r.k.e1))}  e2_err=${med(fault.map((r) => r.k.e2_err))}  ` +
  `m2=${med(fault.map((r) => r.k.m2))}  e3=${med(fault.map((r) => r.k.e3))}  m3=${med(fault.map((r) => r.k.m3))}`);
if (noise.length) {
  console.log(`ノイズ区間（障害なし）の証拠検出: e1=${noise.reduce((a, r) => a + r.k.e1, 0)} ` +
    `e3=${noise.reduce((a, r) => a + r.k.e3, 0)}  ← 0 でなければ判定バグ`);
}

const pct = (n, d) => (d ? ((100 * n) / d).toFixed(1).padStart(5) + "%" : "  n/a");
console.log(`\n条件      ESR(E1)   ESR(E3)   FER(E2)   FER(E3)`);
for (const c of CONDITIONS) {
  const d1 = fault.filter((r) => r.k.e1 >= 1);
  const d3 = fault.filter((r) => r.k.e3 >= 1 && r.k.m3 >= 1);
  const dF2 = fault.filter((r) => r.k.e2_err >= 1 && r.k.m2 >= 1); // 主張が「偽」の区間だけ
  const dF3 = fault.filter((r) => r.k.e3 >= 1 && r.k.m3 >= 1);
  console.log(
    `${c.padEnd(8)} ${pct(d1.filter((r) => r.cond[c].e1).length, d1.length)}   ` +
    `${pct(d3.filter((r) => r.cond[c].e3).length, d3.length)}   ` +
    `${pct(dF2.filter((r) => r.cond[c].e2_claim).length, dF2.length)}   ` +
    `${pct(dF3.filter((r) => r.cond[c].e3_err_alive && !r.cond[c].e3_ctrl_alive).length, dF3.length)}`
  );
}
console.log(`\n書き出し: ${outPath}`);
