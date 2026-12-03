// Market observer — SaucerSwap testnet WHBAR/USDC.
// Live mode reads the V1 pool reserves from the keyless SaucerSwap REST API
// (same source the Day-1 smoke test verified). Simulated mode (dry-run
// default) generates a deterministic seeded price walk so the full decision
// loop can be exercised end-to-end before the Hedera account exists.

const USDC_ID = '0.0.5449'; // testnet USDC pool token (see ../STATUS.md Day 1)
const WHBAR_ID = '0.0.15058';

export async function fetchLivePool(cfg) {
  const res = await fetch(`${cfg.saucerswap.restBase}/pools`);
  if (!res.ok) throw new Error(`SaucerSwap REST ${res.status}`);
  const pools = await res.json();
  const pool = pools.find(p => [p.tokenA.id, p.tokenB.id].includes(USDC_ID) && [p.tokenA.id, p.tokenB.id].includes(WHBAR_ID));
  if (!pool) throw new Error('WHBAR/USDC V1 pool not found');
  const usdcIsA = pool.tokenA.id === USDC_ID;
  // tinybars (8dp) and USDC (6dp) → human units
  const whbar = Number(usdcIsA ? pool.tokenReserveB : pool.tokenReserveA) / 1e8;
  const usdc = Number(usdcIsA ? pool.tokenReserveA : pool.tokenReserveB) / 1e6;
  return {
    source: 'saucerswap-testnet-live',
    poolContractId: pool.contractId,
    price: usdc / whbar, // USD per HBAR
    reserves: { whbar, usdc },
  };
}

// Deterministic PRNG (mulberry32) — same seed ⇒ same walk, so dry-runs are
// reproducible in the audit log and the demo.
export function seededWalk(seed = 42, steps = 40, start = 0.09) {
  let a = seed >>> 0;
  const rnd = () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const prices = [start];
  for (let i = 1; i < steps; i++) {
    const drift = i > steps * 0.6 ? 0.004 : -0.0015; // regime shift late in the walk → EMA crossover fires
    const shock = (rnd() - 0.5) * 0.012;
    prices.push(Math.max(0.01, prices[i - 1] * (1 + drift + shock)));
  }
  return prices;
}

export const SIM_BALANCES = { hbarBalance: 62.5, usdcBalance: 4.10 }; // ~100 HBAR faucet account after a first swap; paper only
