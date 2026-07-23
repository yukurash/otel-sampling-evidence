#!/usr/bin/env node
// Splunk Observability の org メトリクスを取る（送信側と課金側の削減率の比較用）。
//
//   node scripts/splunk-orgmetrics.mjs --start <ms> --stop <ms> [--label A]
//
// SignalFlow の execute エンドポイントを叩いて SSE を読む。
// 取るのは「何本のトレースを受け取ったか」と「そこから何個の MetricSet が
// 作られたか」。**金額は出さない**（Free Edition では正確な単価が出ないため、
// 記事でも削減率だけを扱う）。
import { writeFileSync, mkdirSync, existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnv, REPO_ROOT } from "./lib/env.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const get = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);

const METRICS = [
  "sf.org.apm.numTracesReceived",       // 受け取ったトレース数（送信側）
  "sf.org.apm.numSpansReceived",        // 受け取った span 数（送信側）
  "sf.org.apm.numSpanBytesReceived",    // 受け取ったバイト数（送信側）
  "sf.org.apm.numTroubleshootingMetricSets", // TMS（課金側）
  "sf.org.apm.numMonitoringMetricSets",      // MMS（課金側）
];

async function fetchMetric(metric, startMs, stopMs) {
  const url =
    `https://stream.${env.SPLUNK_REALM}.signalfx.com/v2/signalflow/execute` +
    `?start=${startMs}&stop=${stopMs}&resolution=60000&immediate=true`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "X-SF-Token": env.SPLUNK_ACCESS_TOKEN, "Content-Type": "text/plain" },
    body: `data('${metric}').sum().publish()`,
  });
  if (!res.ok) return { metric, error: `HTTP ${res.status}` };

  const text = await res.text();
  const points = [];
  // SSE の data: 行を寄せ集めてから JSON にする
  for (const block of text.split(/\n\n+/)) {
    if (!block.includes("event: data")) continue;
    const json = block
      .split(/\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5))
      .join("\n");
    try {
      const o = JSON.parse(json);
      for (const d of o.data || []) points.push({ ts: o.logicalTimestampMs, value: d.value });
    } catch {}
  }
  const values = points.map((p) => p.value).filter((v) => typeof v === "number");
  return {
    metric,
    points: points.length,
    sum: values.reduce((a, b) => a + b, 0),
    mean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null,
    max: values.length ? Math.max(...values) : null,
  };
}

const startMs = Number(get("--start"));
const stopMs = Number(get("--stop"));
const label = get("--label", "unlabeled");
if (!startMs || !stopMs) {
  console.error("usage: splunk-orgmetrics.mjs --start <ms> --stop <ms> [--label A]");
  process.exit(2);
}

const out = { label, startMs, stopMs, fetchedAt: new Date().toISOString(), metrics: {} };
for (const m of METRICS) {
  const r = await fetchMetric(m, startMs, stopMs);
  out.metrics[m] = r;
  console.log(`${m.padEnd(45)} sum=${r.sum ?? "-"} mean=${r.mean?.toFixed(1) ?? "-"} (${r.points ?? 0} pts)${r.error ? " " + r.error : ""}`);
}

mkdirSync(resolve(REPO_ROOT, "results"), { recursive: true });
const path = resolve(REPO_ROOT, "results", "orgmetrics.json");
const all = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
all[label] = out;
writeFileSync(path, JSON.stringify(all, null, 2));
console.log(`\n書き出し: results/orgmetrics.json [${label}]`);
