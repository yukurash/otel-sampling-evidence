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

// ブラウザで開いて PNG にするためのラッパー
writeFileSync(
  resolve(outDir, "index.html"),
  `<meta charset="utf-8"><body style="margin:0;background:#fff">` +
    files.map((f) => `<div>${readFileSync(resolve(outDir, f), "utf8")}</div>`).join("") +
    `</body>`
);

console.log(`書き出し: results/charts/ (${files.join(", ")})`);
