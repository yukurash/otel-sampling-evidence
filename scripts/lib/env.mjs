// .env の読み込みと、このリポジトリ共通のパス解決。
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

/** Docker Desktop / Compose に渡すために C:\a\b → C:/a/b にする */
export const toPosix = (p) => p.replace(/\\/g, "/");

export function loadEnv() {
  const file = resolve(REPO_ROOT, ".env");
  const env = {};
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
  // 実行時の環境変数が .env より優先
  for (const k of Object.keys(env)) if (process.env[k]) env[k] = process.env[k];

  const demoDir = resolve(REPO_ROOT, env.OTEL_DEMO_DIR || "../opentelemetry-demo");
  return {
    ...env,
    REPO_ROOT,
    DEMO_DIR: demoDir,
    LEDGER_DIR: resolve(REPO_ROOT, env.LEDGER_DIR || "./ledger"),
    EXTRAS_MAIN: resolve(REPO_ROOT, "collector/otelcol-config-extras.yml"),
    FLAGD_FILE: resolve(demoDir, "src/flagd/demo.flagd.json"),
  };
}
