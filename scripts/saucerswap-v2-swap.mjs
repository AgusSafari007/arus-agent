// REAL SaucerSwap V2 swap — direct router call (no plugin, no API key).
//   node scripts/saucerswap-v2-swap.mjs [hbarAmount]
// Default 0.5 HBAR → testnet USDC via exactInputSingle on router 0.0.1414040,
// fee-3000 pool 0.0.9283328. On success the swap event is written to the HCS
// audit topic so the demo ledger contains the real DeFi action.
import { getConfig } from '../src/config.mjs';
import { swapHbarForUsdc, fetchV2Price, V2 } from '../src/saucerswap-v2.mjs';
import { AuditLog } from '../src/auditlog.mjs';

const cfg = getConfig();
const hbar = Number(process.argv[2] || 0.5);

const price = await fetchV2Price(cfg);
console.log(`V2 pool ${V2.poolId} slot0: tick=${price.tick} price=$${price.priceUsdPerHbar.toFixed(6)}/HBAR`);

const result = await swapHbarForUsdc(cfg, { hbar, slippageBps: 500 });
console.log('swap status:', result.status);
console.log('tx:', result.txId);
console.log('hashscan:', result.hashScanUrl);
console.log(`in: ${hbar} HBAR | expected ≈ ${(result.expectedUsdcRaw / 1e6).toFixed(6)} USDC | minOut ${(result.minOutRaw / 1e6).toFixed(6)} | actual out: ${result.amountOutUsdc.toFixed(6)} USDC`);

if (result.status === 'SUCCESS' && result.amountOutRaw > 0) {
  const audit = new AuditLog(cfg);
  const saved = await audit.log({
    type: 'swap',
    venue: 'saucerswap-v2',
    router: V2.routerId,
    pool: V2.poolId,
    fee: V2.fee,
    side: 'sell',
    pair: 'WHBAR/USDC',
    amountIn: `${hbar} HBAR`,
    amountOut: `${result.amountOutUsdc.toFixed(6)} USDC`,
    priceUsdPerHbar: Number(price.priceUsdPerHbar.toFixed(6)),
    txId: result.txId,
    hashScanUrl: result.hashScanUrl,
  });
  console.log('HCS audit entry: sequence', saved.hcsSequence, 'tx', saved.hcsTxId);
} else {
  console.error('SWAP DID NOT SUCCEED — see status above');
  process.exit(1);
}
