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

## 実測した結果

40インシデント（+障害なしの対照4）× 2ラン。ノイズ区間での誤検出は0件。

**証拠がどれだけ残るか**

| 条件 | 単一トレース型 k=4 | 不在証明型 k=5, m=25 |
|---|---|---|
| 全量 | 100% | 100% |
| 10% | **41.0%** [26.3, 57.5] | **43.6%** [30.0, 57.5] |
| 1% | 10.3% [2.5, 20.5] | 2.6% [0.0, 7.7] |
| tail_sampling | **100%** | **100%** |

`1-(1-p)^k` から計算した予測は、すべてのサンプリング率で95%CIの中に入った。

**偽の証拠が生まれる割合**

| 条件 | 対照 m=2 | 対照 m=25 |
|---|---|---|
| 50% | **21.2%** | 0% |
| 10% | **30.3%** | 2.6% |
| 5% | **36.4%** | 5.1% |
| 1% | 9.1% | 5.1% |
| tail_sampling | **0%** | **0%** |

同じ型の証拠でも、対照の本数だけで 5% と 36% に分かれる。
また偽証拠は**途中で最大**になる。絞りすぎるとエラー側の証拠も消えるので、
人は「見えない」と気づくだけで誤った断定をしないため。

**tag の値が一覧から消える割合（`demo.product.id`、10種類）**

| 条件 | 1時間まとめて | 障害区間45秒ごと |
|---|---|---|
| 10% | 0 / 10 | **5.7（59.1%）** |
| tail_sampling | 0 / 10 | 1.8（18.2%） |

**Splunk 側（12分 × 3条件）**

| 条件 | span 受信 | datapoint 受信 | 新規 MTS |
|---|---|---|---|
| 全量 | 8,220 | 103,126 | 220 |
| 10% | 819（90.0%減） | 88,778（**13.9%減**） | 203（7.7%減） |
| tail | 3,263（60.3%減） | 105,140（**-2.0%**） | 217（1.4%減） |

送信を9割減らしてもメトリクス側は14%しか減らない。系列の数はサンプリングでは減らないため。

> この org（Free Edition, jp0）では `sf.org.apm.numTroubleshootingMetricSets` /
> `numMonitoringMetricSets` / `numTracesReceived` が1点も返らないので、
> TMS 単位の課金側は測れていない。金額も扱わない。

## 使い方

```bash
cp .env.example .env                  # SPLUNK_ACCESS_TOKEN と OTEL_DEMO_DIR を埋める
node scripts/stack.mjs up             # OTel Demo + 台帳パイプラインを起動
node scripts/inject.mjs --calibrate --run A   # 予行。k の分布を見て負荷を決める
node scripts/probe.mjs --attr demo.product.id # 台帳の中身を覗く（証拠セットの条文を書くとき）

node scripts/inject.mjs --run A --incidents 40 --noise 4   # 本計測（E1 + 不在証明・対照多）
node scripts/inject.mjs --run B --incidents 40 --noise 4   # 本計測（不在証明・対照少）

node scripts/judge.mjs --run A        # 台帳 → k / m / ESR / FER
node scripts/bootstrap.mjs --run A    # クラスタブートストラップ95%CI（Wilson 併記）
node scripts/tag-values.mjs --ledger ledger-A --run A --tag demo.product.id
node scripts/verify-assumption.mjs --cond p10   # 前提（トレース単位の一貫性）の検算
node scripts/figures.mjs && node scripts/render-charts.mjs

# Splunk 側（1条件ずつ逐次で送る）
node scripts/splunk-run.mjs --cond A --minutes 12
node scripts/splunk-run.mjs --cond p10 --minutes 12
node scripts/splunk-run.mjs --cond tail --minutes 12
```

ラン間で台帳を退避する。Collector が掴んでいるので、止めてから移すこと。

```bash
docker stop otel-collector && mv ledger ledger-A && mkdir ledger && docker start otel-collector
```

## 検証環境

| 役割 | 使ったもの |
|---|---|
| 観測対象 | OpenTelemetry Demo v2.2.0（Docker Compose、約19サービス） |
| 収集 | OpenTelemetry Collector contrib 0.151.0 |
| バックエンド | Splunk Observability Cloud（realm jp0） |

## ライセンス

MIT
