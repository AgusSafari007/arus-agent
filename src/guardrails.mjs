// Guardrail layer — deterministic vetting of every proposed trade.
// This is the trust story of ARUS: the LLM/strategy may propose anything;
// only proposals that pass EVERY rule below can reach the executor, and
// rejections are written to the audit trail with their reasons.

export function vetProposal(cfg, proposal, ctx) {
  const g = cfg.guardrails;
  const reasons = [];

  if (!g.pairAllowlist.includes(proposal.pair)) {
    reasons.push(`pair ${proposal.pair} not in allowlist [${g.pairAllowlist.join(', ')}]`);
  }
  const maxByPct = ctx.treasuryUsd * g.maxTradePctOfTreasury;
  const cap = Math.min(maxByPct, g.maxTradeUsdHardCap);
  if (proposal.sizeUsd > cap) {
    reasons.push(`size $${proposal.sizeUsd.toFixed(2)} exceeds per-trade cap $${cap.toFixed(2)} ` +
      `(min of ${g.maxTradePctOfTreasury * 100}% of treasury $${ctx.treasuryUsd.toFixed(2)} and hard cap $${g.maxTradeUsdHardCap})`);
  }
  if (ctx.dayPnlUsd <= -g.dailyLossCapUsd) {
    reasons.push(`daily loss cap reached (day PnL $${ctx.dayPnlUsd.toFixed(2)} ≤ -$${g.dailyLossCapUsd}) — loop must halt`);
  }
  if (proposal.expectedSlippageBps > g.maxSlippageBps) {
    reasons.push(`expected slippage ${proposal.expectedSlippageBps} bps > cap ${g.maxSlippageBps} bps`);
  }
  if (!(proposal.sizeUsd > 0)) {
    reasons.push('size must be positive');
  }
  return { approved: reasons.length === 0, reasons, capUsd: cap };
}
