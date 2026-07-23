// 台帳 JSONL（OTLP JSON、1行 = 1 ExportTraceServiceRequest）を span の配列に開く。
//
// file exporter の出力はネストが深いので、判定スクリプトが扱いやすい
// フラットな形に潰しておく。台帳は数百MBになるので行単位のストリームで読む。
import { createReadStream, existsSync } from "node:fs";
import { createInterface } from "node:readline";

const anyValue = (v) => {
  if (v == null) return null;
  if ("stringValue" in v) return v.stringValue;
  if ("intValue" in v) return Number(v.intValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("boolValue" in v) return v.boolValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(anyValue);
  return null;
};

const kvToObj = (kvs) => {
  const o = {};
  for (const kv of kvs || []) o[kv.key] = anyValue(kv.value);
  return o;
};

/**
 * 台帳を1行ずつ読んで span を yield する。
 * status.code: 0=UNSET, 1=OK, 2=ERROR
 */
export async function* readSpans(path) {
  if (!existsSync(path)) return;
  const rl = createInterface({ input: createReadStream(path, "utf8"), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let doc;
    try {
      doc = JSON.parse(line);
    } catch {
      continue; // 書き込み途中の行は捨てる
    }
    for (const rs of doc.resourceSpans || []) {
      const res = kvToObj(rs.resource?.attributes);
      const service = res["service.name"] || "?";
      for (const ss of rs.scopeSpans || []) {
        for (const s of ss.spans || []) {
          yield {
            traceId: s.traceId,
            spanId: s.spanId,
            parentSpanId: s.parentSpanId || null,
            name: s.name,
            kind: s.kind ?? 0,
            startNs: Number(s.startTimeUnixNano),
            endNs: Number(s.endTimeUnixNano),
            durMs: (Number(s.endTimeUnixNano) - Number(s.startTimeUnixNano)) / 1e6,
            statusCode: s.status?.code ?? 0,
            service,
            attrs: kvToObj(s.attributes),
          };
        }
      }
    }
  }
}

/** traceId の集合だけ欲しいとき（出口台帳の生存判定用）。省メモリ */
export async function readTraceIds(path) {
  const ids = new Set();
  for await (const s of readSpans(path)) ids.add(s.traceId);
  return ids;
}

/**
 * トレースごとに span をまとめ、親子鎖をたどれるようにする。
 * 「payment の ERROR span の祖先に checkout がいるか」の判定に使う。
 */
export function buildTraces(spans) {
  const traces = new Map();
  for (const s of spans) {
    if (!traces.has(s.traceId)) traces.set(s.traceId, { id: s.traceId, spans: [], byId: new Map() });
    const t = traces.get(s.traceId);
    t.spans.push(s);
    t.byId.set(s.spanId, s);
  }
  return traces;
}

/** span から根までたどって、条件に合う祖先がいるか。ループは spanId の訪問済みで止める */
export function hasAncestor(trace, span, pred, maxDepth = 64) {
  const seen = new Set([span.spanId]);
  let cur = span;
  for (let i = 0; i < maxDepth; i++) {
    if (!cur.parentSpanId || seen.has(cur.parentSpanId)) return false;
    const parent = trace.byId.get(cur.parentSpanId);
    if (!parent) return false; // 親が別プロセスで欠けている（サンプリングとは別の理由でも起きる）
    if (pred(parent)) return true;
    seen.add(parent.spanId);
    cur = parent;
  }
  return false;
}
