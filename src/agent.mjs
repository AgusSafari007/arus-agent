// ARUS agent core loop: observe → reason → guardrails → execute → log.
//   node src/agent.mjs --dry-run [--cycles 3] [--force-oversize]
// Dry-run is the default and never signs anything: market data comes from
// the seeded simulation (or live pool reads with --live-reads), execution
// is paper-filled behind the gate, and every cycle lands in logs/audit.jsonl.

import { getConfig } from './config.mjs';
import { computeSignals } from './indicators.mjs';
import { seededWalk, fetchLivePool, SIM_BALANCES } from './market.mjs';
import { fetchV2Price, V2 } from './saucerswap-v2.mjs';
import { rationale } from './llm.mjs';
import { vetProposal } from './guardrails.mjs';
import { executeTrade } from './executor.mjs';
import { AuditLog } from './auditlog.mjs';

const args = new Set(process.argv.slice(2));
const argVal = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? Number(process.argv[i + 1]) : dflt;
};
const cycles = argVal('--cycles', 3);
const forceOversize = args.has('--force-oversize');
const liveReads = args.has('--live-reads');
// --live: REAL account balances + REAL V2 slot0 price; the seeded walk is
// used only as the indicator history and is scaled to end at the live price
// (labelled as such in the audit entry). Execution follows the gate.
const liveMode = args.has('--live');

const cfg = getConfig();
const audit = new AuditLog(cfg);

// Deterministic strategy: EMA-crossover + drift. Proposes; never executes.
function propose(signals) {
  const sizeUsd = Math.max(0.1, signals.totalUsd * 0.06); // 6% of treasury — inside the 10% guardrail
  if (signals.trend === 'up' && signals.drift < 0.05) {
    return { pair: 'WHBAR/USDC', side: 'buy', sizeUsd, expectedSlippageBps: 35, reason: 'EMA5 crossed above EMA12 and treasury is not overweight HBAR' };
  }
  if (signals.trend === 'down' || signals.drift > 0.12) {
    return { pair: 'WHBAR/USDC', side: 'sell', sizeUsd, expectedSlippageBps: 35, reason: 'downtrend or treasury overweight HBAR — trim toward target share' };
  }
  return { pair: 'WHBAR/USDC', side: 'hold', sizeUsd: 0, expectedSlippageBps: 0, reason: 'no crossover, drift within band' };
}

async function runCycle(i, prices, balances, dayPnlUsd) {
  let market;
  if (liveMode) {
    market = { source: 'saucerswap-v2-slot0-live + seeded indicator history', price: prices[prices.length - 1], poolContractId: V2.poolId };
  } else if (liveReads) {
    const live = await fetchLivePool(cfg);
    prices.push(live.price);
    market = live;
  } else {
    market = { source: 'simulated-seeded-walk', price: prices[prices.length - 1], poolContractId: '0.0.2661044' };
  }
  const signals = computeSignals(prices, balances);
  let proposal = propose(signals);
  if (forceOversize && i === cycles - 1) {
    // Demo of the rejection path (PLAN.md: one allowed + one blocked trade).
    proposal = { pair: 'WHBAR/USDC', side: 'buy', sizeUsd: signals.totalUsd * 0.6, expectedSlippageBps: 35, reason: 'FORCED oversize proposal to prove the guardrail rejection path' };
  }
  const why = await rationale(cfg, { signals, proposal });
  const entry = {
    cycle: i + 1,
    market: { source: market.source, pool: market.poolContractId, priceUsdPerHbar: Number(signals.price.toFixed(6)) },
    signals: {
      emaFast: Number(signals.emaFast?.toFixed(6)), emaSlow: Number(signals.emaSlow?.toFixed(6)),
      trend: signals.trend, volatility: Number(signals.volatility.toFixed(5)),
      treasuryUsd: Number(signals.totalUsd.toFixed(2)), hbarShare: Number(signals.hbarShare.toFixed(3)),
    },
    proposal,
    rationale: why.text,
    rationaleSource: why.source,
  };
  if (proposal.side === 'hold') {
    entry.verdict = { approved: false, reasons: ['hold — no trade proposed'] };
    entry.execution = null;
  } else {
    const verdict = vetProposal(cfg, proposal, { treasuryUsd: signals.totalUsd, dayPnlUsd });
    entry.verdict = verdict;
    entry.execution = verdict.approved ? await executeTrade(cfg, proposal, { price: signals.price }) : null;
  }
  const saved = await audit.log(entry);
  const tag = entry.execution ? (entry.execution.gatedOff ? 'PAPER (gate off)' : 'EXECUTED') : entry.verdict.approved ? '—' : 'REJECTED';
  console.log(`[cycle ${saved.cycle}] price $${signals.price.toFixed(4)} trend=${signals.trend} → ${proposal.side} $${proposal.sizeUsd.toFixed(2)} :: ${tag}` +
    (entry.verdict.reasons.length ? ` :: ${entry.verdict.reasons.join(' | ')}` : ''));
  return saved;
}

let prices, balances;
if (liveMode) {
  const { priceUsdPerHbar } = await fetchV2Price(cfg);
  const bal = await (await fetch(`${cfg.hedera.mirrorUrl}/api/v1/accounts/${cfg.hedera.accountId}`)).json();
  balances = {
    hbarBalance: bal.balance.balance / 1e8,
    usdcBalance: ((bal.balance.tokens || []).find(t => t.token_id === V2.usdcId)?.balance ?? 0) / 1e6,
  };
  const walk = seededWalk(42, 40);
  const scale = priceUsdPerHbar / walk[walk.length - 1];
  prices = walk.map(p => p * scale);
  console.log(`ARUS LIVE — real balances: ${balances.hbarBalance.toFixed(4)} HBAR + ${balances.usdcBalance.toFixed(4)} USDC @ $${priceUsdPerHbar.toFixed(4)}/HBAR (V2 slot0)`);
} else {
  prices = seededWalk(42, 40);
  balances = { ...SIM_BALANCES };
}
console.log(`ARUS ${liveMode ? 'live' : 'dry-run'} — ${cycles} cycle(s)${forceOversize ? ' + forced oversize on last cycle' : ''}${liveReads ? ' (live pool reads)' : ''}`);
for (let i = 0; i < cycles; i++) {
  // Feed the walk progressively so indicators evolve between cycles
  // (live mode uses the full series so the signal price is the live price).
  await runCycle(i, liveMode ? prices : prices.slice(0, 30 + i * 3), balances, 0);
}
console.log('audit trail → logs/audit.jsonl');
