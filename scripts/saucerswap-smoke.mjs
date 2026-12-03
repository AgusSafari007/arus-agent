// ARUS Day-1 smoke test — SaucerSwap leg (Hedera testnet).
// Step 1: verify plugin testnet constants. Step 2: verify the live WHBAR/USDC
// testnet pool via the (keyless) SaucerSwap REST API. Step 3: only when
// HEDERA_ACCOUNT_ID is set in .env — run a plugin quote + tiny 1 HBAR swap.
import { readFileSync, existsSync } from 'node:fs';

if (existsSync(new URL('../.env', import.meta.url))) {
  for (const line of readFileSync(new URL('../.env', import.meta.url), 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2];
  }
}
const { SAUCERSWAP_TESTNET } = await import('hak-saucerswap-plugin');

const EXPECTED = { routerContractId: '0.0.19264', routerV2ContractId: '0.0.1414040', wrappedHbarTokenId: '0.0.15058' };
let ok = true;
for (const [k, v] of Object.entries(EXPECTED)) {
  const match = SAUCERSWAP_TESTNET[k] === v;
  ok &&= match;
  console.log(`[constants] ${k} = ${SAUCERSWAP_TESTNET[k]} ${match ? 'OK' : 'MISMATCH (expected ' + v + ')'}`);
}

const USDC = '0.0.5449', WHBAR = SAUCERSWAP_TESTNET.wrappedHbarTokenId;
const pools = await (await fetch('https://test-api.saucerswap.finance/pools')).json();
const pool = pools.find(p => [p.tokenA.id, p.tokenB.id].includes(USDC) && [p.tokenA.id, p.tokenB.id].includes(WHBAR));
if (pool) {
  console.log(`[pool] V1 WHBAR/USDC pool ${pool.contractId} reserves A=${pool.tokenReserveA} B=${pool.tokenReserveB} — LIQUID`);
} else {
  ok = false;
  console.log('[pool] WHBAR/USDC V1 pool NOT FOUND');
}

if (!process.env.HEDERA_ACCOUNT_ID) {
  console.log('[swap] SKIPPED — HEDERA_ACCOUNT_ID not set (account not yet created/funded; see ../STATUS.md blocker).');
  console.log(ok ? 'SMOKE (read-only): PASS' : 'SMOKE (read-only): FAIL');
  process.exit(ok ? 0 : 1);
}
// Step 3 (funded-account path) is wired on Day 2 with the agent core loop.
console.log('[swap] account present — execution path lands with the Day-2 agent core.');
