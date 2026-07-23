#!/usr/bin/env node
// results/figures.json から記事用の SVG を描く。依存パッケージなし。
//
//   node scripts/render-charts.mjs
//
// 図の約束: **実線 = k から計算した予測、点 = 実測**。
// 凡例でもキャプションでも必ず分ける。ここを混ぜると、
// 「予測が外れた場所を探す」という記事の主張が成立しなくなる。
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { REPO_ROOT } from "./lib/env.mjs";

const fig = JSON.parse(readFileSync(resolve(REPO_ROOT, "results", "figures.json"), "utf8"));
const outDir = resolve(REPO_ROOT, "results", "charts");
mkdirSync(outDir, { recursive: true });

const W = 760, H = 430, M = { t: 46, r: 24, b: 56, l: 62 };
const iw = W - M.l - M.r, ih = H - M.t - M.b;

// x は対数（1% と 50% を1枚に収めるため）
const xs = (p) => M.l + (iw * (Math.log10(p) - Math.log10(1))) / (Math.log10(100) - Math.log10(1));
const ys = (v) => M.t + ih * (1 - v);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");

const COLORS = ["#2563eb", "#dc2626", "#059669", "#d97706"];

function chart({ title, subtitle, series, yLabel }) {
  const p = [];
  p.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  p.push(`<text x="${M.l}" y="24" font-size="15" font-weight="600" fill="#111827" font-family="sans-serif">${esc(title)}</text>`);
  if (subtitle) p.push(`<text x="${M.l}" y="40" font-size="11" fill="#6b7280" font-family="sans-serif">${esc(subtitle)}</text>`);

  // 目盛り
  for (let v = 0; v <= 1.0001; v += 0.25) {
    p.push(`<line x1="${M.l}" y1="${ys(v)}" x2="${M.l + iw}" y2="${ys(v)}" stroke="#e5e7eb" stroke-width="1"/>`);
    p.push(`<text x="${M.l - 8}" y="${ys(v) + 4}" font-size="11" fill="#6b7280" text-anchor="end" font-family="sans-serif">${(v * 100).toFixed(0)}%</text>`);
  }
  for (const t of [1, 2, 5, 10, 25, 50, 100]) {
    p.push(`<line x1="${xs(t)}" y1="${M.t}" x2="${xs(t)}" y2="${M.t + ih}" stroke="#f3f4f6" stroke-width="1"/>`);
    p.push(`<text x="${xs(t)}" y="${M.t + ih + 18}" font-size="11" fill="#6b7280" text-anchor="middle" font-family="sans-serif">${t}%</text>`);
  }
  p.push(`<text x="${M.l + iw / 2}" y="${H - 12}" font-size="11" fill="#374151" text-anchor="middle" font-family="sans-serif">サンプリング率 p（対数）</text>`);
  p.push(`<text x="14" y="${M.t + ih / 2}" font-size="11" fill="#374151" text-anchor="middle" font-family="sans-serif" transform="rotate(-90 14 ${M.t + ih / 2})">${esc(yLabel)}</text>`);

  let legendY = M.t + 6;
  series.forEach((s, i) => {
    const c = COLORS[i % COLORS.length];
    // 予測（実線）
    if (s.predicted?.length) {
      const d = s.predicted.map((q, j) => `${j ? "L" : "M"}${xs(q.p).toFixed(1)},${ys(q.value).toFixed(1)}`).join(" ");
      p.push(`<path d="${d}" fill="none" stroke="${c}" stroke-width="1.8" opacity="0.55"/>`);
    }
    // 実測（点 + 95%CI のひげ）
    for (const q of s.measured || []) {
      if (q.lo != null && q.hi != null) {
        p.push(`<line x1="${xs(q.p)}" y1="${ys(q.lo)}" x2="${xs(q.p)}" y2="${ys(q.hi)}" stroke="${c}" stroke-width="1.4"/>`);
        p.push(`<line x1="${xs(q.p) - 4}" y1="${ys(q.lo)}" x2="${xs(q.p) + 4}" y2="${ys(q.lo)}" stroke="${c}" stroke-width="1.4"/>`);
        p.push(`<line x1="${xs(q.p) - 4}" y1="${ys(q.hi)}" x2="${xs(q.p) + 4}" y2="${ys(q.hi)}" stroke="${c}" stroke-width="1.4"/>`);
      }
      p.push(`<circle cx="${xs(q.p)}" cy="${ys(q.value)}" r="4.5" fill="${c}" stroke="#fff" stroke-width="1.4"/>`);
    }
    // tail は p 軸に乗らないので右端の外に置く
    if (s.tail) {
      const x = M.l + iw + 8;
      p.push(`<circle cx="${x}" cy="${ys(s.tail.value)}" r="4.5" fill="${c}" stroke="#fff" stroke-width="1.4"/>`);
      p.push(`<text x="${x + 8}" y="${ys(s.tail.value) + 4}" font-size="10" fill="${c}" font-family="sans-serif">tail</text>`);
    }
    p.push(`<circle cx="${M.l + 14}" cy="${legendY}" r="4.5" fill="${c}"/>`);
    p.push(`<line x1="${M.l + 24}" y1="${legendY}" x2="${M.l + 44}" y2="${legendY}" stroke="${c}" stroke-width="1.8" opacity="0.55"/>`);
    p.push(`<text x="${M.l + 50}" y="${legendY + 4}" font-size="11" fill="#374151" font-family="sans-serif">${esc(s.label)}</text>`);
    legendY += 17;
  });
  p.push(`<text x="${M.l + iw}" y="${H - 12}" font-size="10" fill="#9ca3af" text-anchor="end" font-family="sans-serif">● 実測（ひげは95%CI）　― k からの予測</text>`);

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${p.join("")}</svg>`;
}

const c = fig.figures.esrCurve;
const files = [];

// どの系列を載せるか。同じ図に並べても意味がある組だけ選ぶ。
const pick = (key, label) =>
  c.measured[key] ? { label, measured: c.measured[key], predicted: c.predicted[key], tail: c.tail[key] } : null;

// 図1: 証拠生存率（同じラン＝同じトラフィック条件で比べる）
const esrSeries = [
  pick("ESR(E1)@A", `単一トレース型  k=${c.kMedian["ESR(E1)@A"]}`),
  pick("ESR(E3)@A", `不在証明型  k=${c.kMedian["ESR(E3)@A"]}, m=${c.mMedian["ESR(E3)@A"]}`),
].filter(Boolean);
if (esrSeries.length) {
  const svg = chart({
    title: "サンプリング率と、根因を断定できる証拠が残る割合",
    subtitle: "点＝実測（ひげは95%CI）／実線＝インシデントごとの実測 k から計算した予測",
    series: esrSeries,
    yLabel: "証拠生存率 ESR",
  });
  writeFileSync(resolve(outDir, "fig1-esr-curve.svg"), svg);
  files.push("fig1-esr-curve.svg");
}

// 図2: 偽証拠率。同じ「不在証明型」で、対照の本数 m だけが違う2つを並べる。
// ここが記事の山場なので、この2本以外は載せない。
const ferSeries = [
  pick("FER(E2)@B", `対照が少ない  m=${c.mMedian["FER(E2)@B"]}（決済の成功）`),
  pick("FER(E3)@A", `対照が多い  m=${c.mMedian["FER(E3)@A"]}（他商品の成功）`),
].filter(Boolean);
if (ferSeries.length) {
  const svg = chart({
    title: "「他では起きていない」が偽のまま成立してしまう割合",
    subtitle: "点＝実測（ひげは95%CI）／実線＝予測 (1-(1-p)^k)×(1-p)^m。エラー側の証拠が残り、かつ対照が全部消える確率",
    series: ferSeries,
    yLabel: "偽証拠率 FER",
  });
  writeFileSync(resolve(outDir, "fig2-fer-curve.svg"), svg);
  files.push("fig2-fer-curve.svg");
}

// ── 棒グラフ（比較用）───────────────────────────────────────────
function bars({ title, subtitle, groups, series, yMax, yLabel, fmt = (v) => v.toFixed(0) }) {
  const p = [];
  const gw = iw / groups.length;
  const bw = Math.min(52, (gw - 24) / series.length);
  p.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  p.push(`<text x="${M.l}" y="24" font-size="15" font-weight="600" fill="#111827" font-family="sans-serif">${esc(title)}</text>`);
  if (subtitle) p.push(`<text x="${M.l}" y="40" font-size="11" fill="#6b7280" font-family="sans-serif">${esc(subtitle)}</text>`);

  for (let i = 0; i <= 4; i++) {
    const v = (yMax * i) / 4;
    const y = M.t + ih * (1 - v / yMax);
    p.push(`<line x1="${M.l}" y1="${y}" x2="${M.l + iw}" y2="${y}" stroke="#e5e7eb" stroke-width="1"/>`);
    p.push(`<text x="${M.l - 8}" y="${y + 4}" font-size="11" fill="#6b7280" text-anchor="end" font-family="sans-serif">${fmt(v)}</text>`);
  }
  p.push(`<text x="14" y="${M.t + ih / 2}" font-size="11" fill="#374151" text-anchor="middle" font-family="sans-serif" transform="rotate(-90 14 ${M.t + ih / 2})">${esc(yLabel)}</text>`);

  groups.forEach((g, gi) => {
    const cx = M.l + gw * gi + gw / 2;
    p.push(`<text x="${cx}" y="${M.t + ih + 20}" font-size="11" fill="#374151" text-anchor="middle" font-family="sans-serif">${esc(g)}</text>`);
    series.forEach((s, si) => {
      const v = s.values[gi];
      if (v == null) return;
      const h = Math.max(1, (ih * v) / yMax);
      const x = cx - (bw * series.length) / 2 + bw * si;
      p.push(`<rect x="${x}" y="${M.t + ih - h}" width="${bw - 4}" height="${h}" fill="${COLORS[si % COLORS.length]}" rx="2"/>`);
      p.push(`<text x="${x + (bw - 4) / 2}" y="${M.t + ih - h - 5}" font-size="10" fill="#374151" text-anchor="middle" font-family="sans-serif">${fmt(v)}</text>`);
    });
  });

  let ly = M.t + 6;
  series.forEach((s, si) => {
    p.push(`<rect x="${M.l + 12}" y="${ly - 7}" width="12" height="12" fill="${COLORS[si % COLORS.length]}" rx="2"/>`);
    p.push(`<text x="${M.l + 30}" y="${ly + 3}" font-size="11" fill="#374151" font-family="sans-serif">${esc(s.label)}</text>`);
    ly += 17;
  });
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${p.join("")}</svg>`;
}

const load = (f) => {
  const p = resolve(REPO_ROOT, "results", f);
  try {
    return JSON.parse(readFileSync(p, "utf8"));
  } catch {
    return null;
  }
};

// 図3: タグ値の消失（見る窓の長さで結論が逆転する）
const tv = load("tagvalues-ledger-A.json");
if (tv?.perIncident?.["demo.product.id"]) {
  const per = tv.perIncident["demo.product.id"].byCondition;
  const whole = tv.tags["demo.product.id"].byCondition;
  const conds = ["p50", "p25", "p10", "p05", "p01", "tail"];
  const labels = { p50: "50%", p25: "25%", p10: "10%", p05: "5%", p01: "1%", tail: "tail" };
  writeFileSync(
    resolve(outDir, "fig3-tag-values.svg"),
    bars({
      title: "Tag Spotlight から値が行ごと消える割合",
      subtitle: "demo.product.id（10種類）。同じデータでも、見る窓の長さで結論が正反対になる",
      groups: conds.map((c) => labels[c]),
      series: [
        { label: "1時間まとめて見たとき", values: conds.map((c) => (100 * whole[c].lost) / tv.tags["demo.product.id"].totalValues) },
        { label: "障害区間45秒ごとに見たとき", values: conds.map((c) => 100 * per[c].lostRate) },
      ],
      yMax: 100,
      yLabel: "消えた値の割合",
      fmt: (v) => `${v.toFixed(0)}%`,
    })
  );
  files.push("fig3-tag-values.svg");
}

// 図4: 送信は減るのにメトリクスは減らない ＋ サンプラの置き場所
const org = load("orgmetrics.json");
if (org?.A) {
  const conds = ["p10", "p10-after", "tail"].filter((c) => org[c]);
  const labels = { p10: "10%\n（サンプラが前）", "p10-after": "10%\n（サンプラが後ろ）", tail: "tail_sampling" };
  const red = (c, m) => 100 * (1 - org[c].metrics[m].sum / org.A.metrics[m].sum);
  writeFileSync(
    resolve(outDir, "fig4-reduction.svg"),
    bars({
      title: "送信は9割減っても、メトリクスは減らない",
      subtitle: "全量を基準にした削減率。マイナスは「減らなかった」",
      groups: conds.map((c) => labels[c].replace("\n", " ")),
      series: [
        { label: "span 送信の削減率", values: conds.map((c) => red(c, "sf.org.apm.numSpansReceived")) },
        { label: "datapoint の削減率", values: conds.map((c) => red(c, "sf.org.numDatapointsReceived")) },
      ],
      yMax: 100,
      yLabel: "削減率",
      fmt: (v) => `${v.toFixed(0)}%`,
    })
  );
  files.push("fig4-reduction.svg");
}

// 図5: k / m の分布（証拠が何本に散っているか）
const ciA = load("ci-A.json");
const ciB = load("ci-B.json");
if (ciA && ciB) {
  const hist = (vals, maxBin) => {
    const h = new Array(maxBin + 1).fill(0);
    for (const v of vals) h[Math.min(v, maxBin)]++;
    return h.map((c) => (100 * c) / vals.length);
  };
  const MAXB = 10;
  const k1 = ciA.metrics["ESR(E1)"].kValues;
  const m2 = ciB.metrics["FER(E2)"].mValues;
  writeFileSync(
    resolve(outDir, "fig5-k-distribution.svg"),
    bars({
      title: "証拠は何本のトレースに散っているか",
      subtitle: "1インシデント（45秒）あたりの本数。ここが小さいほどサンプリングに弱い",
      groups: Array.from({ length: MAXB + 1 }, (_, i) => (i === MAXB ? `${MAXB}+` : String(i))),
      series: [
        { label: "根因の証拠トレース k（単一トレース型）", values: hist(k1, MAXB) },
        { label: "不在証明を支える対照 m（決済の成功）", values: hist(m2, MAXB) },
      ],
      yMax: 60,
      yLabel: "インシデントの割合",
      fmt: (v) => `${v.toFixed(0)}%`,
    })
  );
  files.push("fig5-k-distribution.svg");
}

// ブラウザで開いて PNG にするためのラッパー
writeFileSync(
  resolve(outDir, "index.html"),
  `<meta charset="utf-8"><body style="margin:0;background:#fff">` +
    files.map((f) => `<div>${readFileSync(resolve(outDir, f), "utf8")}</div>`).join("") +
    `</body>`
);

console.log(`書き出し: results/charts/ (${files.join(", ")})`);
