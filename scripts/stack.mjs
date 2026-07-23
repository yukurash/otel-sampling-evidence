#!/usr/bin/env node
// OTel Demo + 台帳パイプラインの起動/停止。
//
//   node scripts/stack.mjs up [--extras <path>]   起動（既定は並列サンプラ台帳）
//   node scripts/stack.mjs down                   停止
//   node scripts/stack.mjs reload [--extras <p>]  Collector だけ設定差し替えで再起動
//   node scripts/stack.mjs ps | logs
//
// compose のプロジェクトディレクトリは demo 側になるので、こちら側のパスは
// すべて絶対パス（POSIX 形式）に直して環境変数で渡す。
import { spawnSync } from "node:child_process";
import { mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnv, toPosix, REPO_ROOT } from "./lib/env.mjs";

const env = loadEnv();
const args = process.argv.slice(2);
const cmd = args[0] || "up";
const extrasArg = args.includes("--extras") ? args[args.indexOf("--extras") + 1] : null;
const extras = extrasArg ? resolve(REPO_ROOT, extrasArg) : env.EXTRAS_MAIN;

if (!existsSync(env.DEMO_DIR)) {
  console.error(`OTel Demo が見つからない: ${env.DEMO_DIR}\n.env の OTEL_DEMO_DIR を確認すること。`);
  process.exit(1);
}
mkdirSync(env.LEDGER_DIR, { recursive: true });

const composeArgs = [
  "compose",
  "-f", toPosix(resolve(env.DEMO_DIR, "compose.yaml")),
  "-f", toPosix(resolve(REPO_ROOT, "compose.ledger.yml")),
];

const childEnv = {
  ...process.env,
  LEDGER_HOST_DIR: toPosix(env.LEDGER_DIR),
  OTEL_COLLECTOR_CONFIG_EXTRAS: toPosix(extras),
  COLLECTOR_MEM: process.env.COLLECTOR_MEM || "2G",
  SPLUNK_REALM: env.SPLUNK_REALM || "",
  SPLUNK_ACCESS_TOKEN: env.SPLUNK_ACCESS_TOKEN || "",
};

function run(extra, opts = {}) {
  const a = [...composeArgs, ...extra];
  console.log(`$ docker ${a.map((x) => (x.includes(" ") ? `"${x}"` : x)).join(" ")}`);
  const r = spawnSync("docker", a, { stdio: "inherit", env: childEnv, cwd: env.DEMO_DIR, ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

switch (cmd) {
  case "up":
    console.log(`extras : ${extras}`);
    console.log(`ledger : ${env.LEDGER_DIR}`);
    run(["up", "-d", "--remove-orphans"]);
    break;
  case "down":
    run(["down", "--remove-orphans"]);
    break;
  case "reload":
    console.log(`extras : ${extras}`);
    run(["up", "-d", "--force-recreate", "--no-deps", "otel-collector"]);
    break;
  case "ps":
    run(["ps"]);
    break;
  case "logs":
    run(["logs", "--tail", "80", "otel-collector"]);
    break;
  default:
    console.error(`unknown command: ${cmd}`);
    process.exit(2);
}
