// 予測式。bootstrap.mjs と figures.mjs で同じものを使う。
//
// 証拠が k 本のトレースに散っているとき、サンプリング率 p で
// 少なくとも1本残る確率は  1-(1-p)^k
// 対照が m 本のとき、その全部が消える確率は  (1-p)^m
//
// FER（誤った主張が成立してしまう確率）は、この2つの積になる。
// 「対照が全部消える」だけでは足りない。**エラー側の証拠が生き残っている**
// ことも要る。証拠ごと消えたら、人は「見えない」と気づくだけで、
// 誤った断定はしないからだ。
//   FER_pred = (1-(1-p)^k) × (1-p)^m
//
// この項を落とすと、サンプリング率を下げるほど FER が上がり続ける
// という誤った予測になる。実際には FER は**途中で最大**になる。

export const survive = (p, k) => 1 - Math.pow(1 - p, k);
export const allDropped = (p, m) => Math.pow(1 - p, m);

export const PRED = {
  "ESR(E1)": (p, k) => survive(p, k),
  "ESR(E3)": (p, k, m) => survive(p, k) * survive(p, m),
  "FER(E2)": (p, k, m) => survive(p, k) * allDropped(p, m),
  "FER(E3)": (p, k, m) => survive(p, k) * allDropped(p, m),
};

/** インシデントごとの k / m で計算して平均する（これが正しい期待値） */
export function predictByIncident(name, p, kValues, mValues) {
  const f = PRED[name];
  if (!f || !kValues?.length) return null;
  let s = 0;
  for (let i = 0; i < kValues.length; i++) s += f(p, kValues[i], mValues?.[i] ?? 0);
  return s / kValues.length;
}
