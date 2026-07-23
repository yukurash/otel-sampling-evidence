# otel-sampling-evidence

OpenTelemetry のトレースをサンプリングしたとき、**「根因を一意に断定できる証拠」がどれだけ生き残るか**を実測する検証リポジトリ。

障害を注入した OpenTelemetry Demo のトレースを、1本の Collector の中で**サンプラ7条件に同時分岐**させ、
サンプラ通過前（入口台帳）と通過後（出口台帳）の集合演算だけで判定する。

```
[OTel Demo] → otlp → [ingress] ─ file/ingress → ingress.jsonl        ← 分母・k・ground truth
                          └─ forward/fanout ─┬→ (サンプラ無し)      → egress_A.jsonl
                                             ├→ probabilistic  1%   → egress_p01.jsonl
                                             ├→ probabilistic  5%   → egress_p05.jsonl
                                             ├→ probabilistic 10%   → egress_p10.jsonl
                                             ├→ probabilistic 25%   → egress_p25.jsonl
                                             ├→ probabilistic 50%   → egress_p50.jsonl
                                             └→ tail_sampling       → egress_tail.jsonl
```

同一のトレースストリームを全条件が同時に見るので、条件間は**完全なペア設計**になる。
順序効果の統制（ラテン方格）や条件ごとの再実行が要らず、`tail_sampling` のように
オフライン再現できないサンプラも同じ物差しで測れる。

## 測るもの

| 指標 | 定義 |
|---|---|
| **k** | 1インシデント区間内で、証拠セットの各要素条件を満たす**独立トレースの本数**。実測でしか出ない量 |
| **ESR**（証拠生存率） | 全量で成立した証拠セットが、サンプリング後も成立している割合。`(1-(1-p)^k)` 型の予測値と並べる |
| **FER**（偽証拠率） | 「他では起きていない」という**不在証明**が、対照トレースの間引きによって**偽に成立**した割合。`(1-p)^m` で決まる |

証拠セットは3類型（単一トレース型 / 不在証明型 / 傾向型）を `evidence/definitions.md` に事前定義してある。

## 使い方

```bash
cp .env.example .env    # SPLUNK_ACCESS_TOKEN と OTEL_DEMO_DIR を埋める
node scripts/preflight.mjs           # 疎通確認（Docker / demo / Splunk トークン）
node scripts/stack.mjs up            # OTel Demo + 台帳パイプラインを起動
node scripts/inject.mjs --calibrate  # 予行 5分。k の分布を見て負荷を決める
node scripts/inject.mjs --run e1     # 本計測
node scripts/judge.mjs               # 台帳 → k / m / ESR / FER
node scripts/bootstrap.mjs           # クラスタブートストラップ95%CI（Wilson 併記）
node scripts/figures.mjs             # 図表データを results/ に出力
```

## 検証環境

| 役割 | 使ったもの |
|---|---|
| 観測対象 | OpenTelemetry Demo v2.2.0（Docker Compose、約19サービス） |
| 収集 | OpenTelemetry Collector contrib 0.151.0 |
| バックエンド | Splunk Observability Cloud（realm jp0） |

## ライセンス

MIT
