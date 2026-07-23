#!/usr/bin/env node
// OpenTelemetry Demo の feature flag を ON/OFF する（flagd の JSON を書き換える）。
//
//   node scripts/set-flag.mjs <flagName> <variant>
//   node scripts/set-flag.mjs --reset
//
// flagd は Windows の bind mount だとファイル監視が効かないことがあるので、
// 呼び出し側で `docker restart flagd` すること（inject.mjs はそうしている）。
//
// productCatalogFailure は targeting に
//   {"if": [{"==": [{"var":"product_id"}, "OLJCESPC7Z"]}, <then>, <else>]}
// を最初から持っている。then 枝だけを on にすると
// **その商品IDだけが失敗し、他の商品は成功し続ける**。
// 「他では起きていない」という不在証明型の証拠は、この対照があって初めて成立する。
import { readFileSync, writeFileSync } from "node:fs";
import { loadEnv } from "./lib/env.mjs";

const { FLAGD_FILE } = loadEnv();
const j = JSON.parse(readFileSync(FLAGD_FILE, "utf8"));

function setOne(f, variant) {
  f.defaultVariant = variant;
  if (f.targeting && Array.isArray(f.targeting.if)) f.targeting.if[1] = variant; // then 枝
}

const [, , a, b] = process.argv;
if (a === "--reset") {
  for (const f of Object.values(j.flags)) setOne(f, "off");
  console.log("all flags -> off");
} else {
  if (!a) {
    console.error("usage: set-flag.mjs <flag> <variant> | --reset");
    process.exit(2);
  }
  if (!j.flags[a]) {
    console.error(`flag not found: ${a}\navailable: ${Object.keys(j.flags).join(", ")}`);
    process.exit(1);
  }
  setOne(j.flags[a], b || "on");
  console.log(`${a} -> ${b || "on"}`);
}
writeFileSync(FLAGD_FILE, JSON.stringify(j, null, 2));
