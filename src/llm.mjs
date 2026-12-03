// LLM rationale provider — the LLM writes the *reasoning text* only.
// Execution decisions are proposed by the deterministic strategy and vetted
// by the guardrail layer, so the demo never depends on the LLM being right
// (PLAN.md §3). Uses any OpenAI-compatible endpoint from .env
// (LLM_BASE_URL / LLM_API_KEY / LLM_MODEL). With no key configured it falls
// back to a template rationale and marks it as such — never silently.

export async function rationale(cfg, { signals, proposal }) {
  if (cfg.llm.baseUrl && cfg.llm.apiKey && cfg.llm.model) {
    try {
      const res = await fetch(`${cfg.llm.baseUrl.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.llm.apiKey}` },
        body: JSON.stringify({
          model: cfg.llm.model,
          messages: [
            { role: 'system', content: 'You are ARUS, an autonomous DeFi agent. In 2-3 sentences, explain the trade decision from the given signals. Be concrete, mention the numbers, no hype.' },
            { role: 'user', content: JSON.stringify({ signals, proposal }) },
          ],
          temperature: 0.3,
          max_tokens: 160,
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = data.choices?.[0]?.message?.content?.trim();
        if (text) return { text, source: `llm:${cfg.llm.model}` };
      }
    } catch { /* fall through to template */ }
  }
  const dir = proposal.side === 'buy' ? 'accumulate HBAR' : proposal.side === 'sell' ? 'trim HBAR into USDC' : 'stand aside';
  const text = `EMA5 ${signals.emaFast?.toFixed(4)} vs EMA12 ${signals.emaSlow?.toFixed(4)} → trend ${signals.trend}; ` +
    `realised vol ${(signals.volatility * 100).toFixed(2)}%, treasury drift ${(signals.drift * 100).toFixed(1)}% vs target. ` +
    `Decision: ${dir} (${proposal.reason}).`;
  return { text, source: 'template-fallback (no LLM key configured)' };
}
