// 「証拠になるトレース」を狙った本数だけ立てるための小さなドライバ。
//
// load-generator（locust）は背景ノイズとして走らせたまま、こちらで
// チェックアウトと商品参照のレートを直接握る。k（証拠が何本のトレースに
// 散っているか）を実験者が決められるようにするのが目的。
// リクエストは frontend-proxy → frontend → checkout → payment という
// 通常の経路をそのまま通るので、トレースの形は locust のものと変わらない。

const BASE = process.env.DEMO_BASE_URL || "http://localhost:8080";

// demo の astronomy-db に入っている商品ID。OLJCESPC7Z は
// productCatalogFailure の targeting 対象（＝壊す側）。
export const FAILING_PRODUCT = "OLJCESPC7Z";
export const OTHER_PRODUCTS = [
  "1YMWWN1N4O", "L9ECAV7KIM", "2ZYFJ3GM2N", "66VCHSJNUP",
  "0PUK6V6EV0", "9SIQT8TOJO", "LS4PSXUNUM", "HQTGWGPNH4", "6E92ZMYYFZ",
];

const PERSON = {
  email: "evidence-survival@example.com",
  address: {
    streetAddress: "1600 Amphitheatre Parkway",
    zipCode: "94043",
    city: "Mountain View",
    state: "CA",
    country: "United States",
  },
  userCurrency: "USD",
  creditCard: {
    creditCardNumber: "4432-8015-6152-0454",
    creditCardExpirationMonth: 1,
    creditCardExpirationYear: 2039,
    creditCardCvv: 672,
  },
};

let uid = 0;
const newUser = () => `esv-${process.pid}-${++uid}`;

async function req(path, init = {}, timeoutMs = 15000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`${BASE}${path}`, { ...init, signal: ac.signal });
    // body を読み切らないと keep-alive が詰まる
    await r.arrayBuffer().catch(() => {});
    return r.status;
  } catch {
    return 0; // タイムアウト/接続失敗。呼び出し側で数える
  } finally {
    clearTimeout(t);
  }
}

const json = (body) => ({
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

/** 商品を1つ見るだけ。product-catalog の GetProduct を1本立てる */
export const viewProduct = (pid) => req(`/api/products/${pid}`);

/**
 * カートに入れて決済まで通す。payment/charge を1本立てる。
 * 決済が失敗しても（それが狙いなので）例外にはしない。
 */
export async function checkout(productId) {
  const userId = newUser();
  await req(`/api/products/${productId}`);
  await req(`/api/cart`, json({ item: { productId, quantity: 1 }, userId }));
  return req(`/api/checkout?currencyCode=USD`, json({ ...PERSON, userId }));
}

/** ランダムに1つ選ぶ（OLJCESPC7Z は除く） */
export const someOtherProduct = () =>
  OTHER_PRODUCTS[Math.floor(Math.random() * OTHER_PRODUCTS.length)];

/**
 * 指定レートでタスクを撒く。duration の間、毎分 perMin 回。
 * 等間隔ではなく ±30% のゆらぎを入れる（等間隔だと locust の背景と
 * 位相が揃ってしまい、不自然な相関が出る）。
 */
export async function rate(perMin, durationMs, task) {
  if (perMin <= 0) return 0;
  const interval = 60000 / perMin;
  const end = Date.now() + durationMs;
  let n = 0;
  const inflight = [];
  while (Date.now() < end) {
    inflight.push(task().then(() => n++).catch(() => {}));
    const jitter = interval * (0.7 + Math.random() * 0.6);
    const wait = Math.min(jitter, Math.max(0, end - Date.now()));
    await new Promise((r) => setTimeout(r, wait));
  }
  await Promise.allSettled(inflight);
  return n;
}
