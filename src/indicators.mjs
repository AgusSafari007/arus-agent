// Indicator engine — pure functions over a price series (oldest → newest).

export function ema(values, period) {
  if (values.length === 0) return null;
  const k = 2 / (period + 1);
  let e = values[0];
  for (let i = 1; i < values.length; i++) e = values[i] * k + e * (1 - k);
  return e;
}

export function realizedVolatility(values, window = 12) {
  const slice = values.slice(-window - 1);
  if (slice.length < 3) return 0;
  const rets = [];
  for (let i = 1; i < slice.length; i++) rets.push(Math.log(slice[i] / slice[i - 1]));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const varr = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
  return Math.sqrt(varr);
}

// Balance drift: how far the current HBAR share of the treasury sits from the
// target share (rebalance pressure). Positive = overweight HBAR.
export function balanceDrift({ hbarBalance, usdcBalance, price, targetHbarShare = 0.5 }) {
  const hbarUsd = hbarBalance * price;
  const total = hbarUsd + usdcBalance;
  if (total <= 0) return { drift: 0, totalUsd: 0, hbarShare: 0 };
  const hbarShare = hbarUsd / total;
  return { drift: hbarShare - targetHbarShare, totalUsd: total, hbarShare };
}

export function computeSignals(prices, balances) {
  const price = prices[prices.length - 1];
  const emaFast = ema(prices, 5);
  const emaSlow = ema(prices, 12);
  const vol = realizedVolatility(prices);
  const driftInfo = balanceDrift({ ...balances, price });
  return {
    price,
    emaFast,
    emaSlow,
    trend: emaFast === null || emaSlow === null ? 'unknown' : emaFast > emaSlow ? 'up' : emaFast < emaSlow ? 'down' : 'flat',
    volatility: vol,
    ...driftInfo,
  };
}
