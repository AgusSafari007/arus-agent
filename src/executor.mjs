// SaucerSwap executor (Hedera testnet).
// Day 3: the live path is the DIRECT V2-router integration in
// src/saucerswap-v2.mjs (exactInputSingle on router 0.0.1414040, fee-3000
// pool 0.0.9283328) — the plugin's API quote route is dead on the live
// testnet API (404, plugin↔API drift), so the plugin is no longer in the
// execution path. While the gate is closed (see executionGate in
// config.mjs) the executor returns a paper fill at the observed price.

import { executionGate } from './config.mjs';
import { fetchV2Price, swapHbarForUsdc, swapUsdcForHbar, V2 } from './saucerswap-v2.mjs';

const { SAUCERSWAP_TESTNET } = await import('hak-saucerswap-plugin');

export const TESTNET_CONSTANTS = {
  routerV1: SAUCERSWAP_TESTNET.routerContractId,       // 0.0.19264
  routerV2: SAUCERSWAP_TESTNET.routerV2ContractId,     // 0.0.1414040
  whbar: SAUCERSWAP_TESTNET.wrappedHbarTokenId,        // 0.0.15058
  usdc: '0.0.5449',
};

// Min-out tolerance applied at execution time (separate from the guardrail
// layer's *expected*-slippage vetting): testnet V2 pool, small sizes.
const EXECUTION_SLIPPAGE_BPS = 300;

export async function executeTrade(cfg, proposal, market) {
  const gate = executionGate(cfg);
  if (!gate.open) {
    // Paper fill: what the trade would have done at the observed price.
    const hbarDelta = proposal.side === 'buy' ? proposal.sizeUsd / market.price : -proposal.sizeUsd / market.price;
    return {
      executed: false,
      gatedOff: true,
      gateReason: gate.reason,
      paperFill: { side: proposal.side, sizeUsd: proposal.sizeUsd, price: market.price, hbarDelta },
      txId: null,
      hashScanUrl: null,
    };
  }

  // Live path — direct V2 router. Prices are re-read from the pool's slot0
  // inside the swap helpers, so sizing uses the execution venue's own price.
  if (proposal.side === 'sell') {
    const { priceUsdPerHbar } = await fetchV2Price(cfg);
    const hbar = proposal.sizeUsd / priceUsdPerHbar;
    const r = await swapHbarForUsdc(cfg, { hbar, slippageBps: EXECUTION_SLIPPAGE_BPS });
    return {
      executed: r.status === 'SUCCESS' && r.amountOutRaw > 0,
      venue: 'saucerswap-v2',
      router: V2.routerId,
      pool: V2.poolId,
      side: 'sell',
      sizeUsd: proposal.sizeUsd,
      amountIn: `${hbar.toFixed(6)} HBAR`,
      amountOut: `${r.amountOutUsdc.toFixed(6)} USDC`,
      priceUsdPerHbar: Number(r.priceUsdPerHbar.toFixed(6)),
      txId: r.txId,
      status: r.status,
      hashScanUrl: r.hashScanUrl,
    };
  }
  if (proposal.side === 'buy') {
    const usdcRaw = Math.round(proposal.sizeUsd * 1e6);
    const bal = await (await fetch(`${cfg.hedera.mirrorUrl}/api/v1/accounts/${cfg.hedera.accountId}`)).json();
    const usdcBal = (bal.balance.tokens || []).find(t => t.token_id === V2.usdcId)?.balance ?? 0;
    if (usdcBal < usdcRaw) {
      return {
        executed: false,
        gatedOff: false,
        reason: `insufficient USDC balance (${usdcBal / 1e6} < ${proposal.sizeUsd}) for buy — skipped, not a guardrail rejection`,
        txId: null,
        hashScanUrl: null,
      };
    }
    const r = await swapUsdcForHbar(cfg, { usdcRaw, slippageBps: EXECUTION_SLIPPAGE_BPS });
    return {
      executed: r.status === 'SUCCESS',
      venue: 'saucerswap-v2',
      router: V2.routerId,
      pool: V2.poolId,
      side: 'buy',
      sizeUsd: proposal.sizeUsd,
      amountIn: `${proposal.sizeUsd.toFixed(6)} USDC`,
      hbarDeltaTinybars: r.hbarDeltaTinybars,
      priceUsdPerHbar: Number(r.priceUsdPerHbar.toFixed(6)),
      txId: r.txId,
      status: r.status,
      hashScanUrl: r.hashScanUrl,
    };
  }
  return { executed: false, gatedOff: false, reason: `unsupported side ${proposal.side}`, txId: null, hashScanUrl: null };
}
