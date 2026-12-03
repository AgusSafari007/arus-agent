# ARUS — the agent with a name, a trading desk, and a public conscience

An autonomous market agent that trades on Hedera (SaucerSwap) and Uniswap under hard guardrails, carries a resolvable ENSv2 identity, and writes every decision it makes to an immutable Hedera Consensus Service audit trail that anyone can verify live.

Built for ETHGlobal **Agentic Markets** (Dec 3–10, 2026) by Agus Safari (solo).

## Target prize tracks
- **Hedera — Smartest DeFi Agent** ($7,000): LLM-assisted decisions + real SaucerSwap testnet trades, deterministic guardrails, HCS audit trail.
- **ENS — Best Integration of AI Agents with ENSv2** ($5,000): agent fleet as an ENSv2 subtree on Sepolia; Enhanced Access Control delegates record editing to the agent's own key; MCP/A2A + payment-preference text records; live demo resolves names in real time.
- **Uniswap — Build with Uniswap** ($3,000): genuine Uniswap v3 quote + swap execution on Base Sepolia (self-seeded mock pool). See FEEDBACK.md.

## Live demo
Static dashboard in `dashboard/` (serve this repo root, open `/dashboard/`): resolves `arusmarkets.eth` live via the ENSv2 Universal Resolver, streams the HCS audit topic `0.0.11711462` from the mirror node (chunk-reassembled), and shows the Uniswap leg from `logs/uniswap-leg-result.json`.

## Status
Day 1 (Thu 3 Dec 2026): foundations & de-risking — Hedera testnet account, SaucerSwap smoke test, ENSv2 identity leg kickoff.
Day 2 (Thu 3 Dec 2026): agent core loop built + dry-run proven; Hedera account live (0.0.11711429), HCS audit topic created (0.0.11711462); Sepolia "wallet failure" root-caused to a repriced gas schedule (always `eth_estimateGas` ×1.15, never hard-code 21,000).
Day 3 (Thu 3 Dec 2026): ALL legs executed for real — SaucerSwap V2 swaps on Hedera testnet via a direct `exactInputSingle` to the V2 router (0.5 HBAR → 1.172846 USDC; one fully autonomous live cycle 0.416188 HBAR → 0.976134 USDC; a forced-oversize proposal REJECTED by the guardrails, all on the public HCS ledger); `arusmarkets.eth` registered on ENSv2/Sepolia with trader./treasury./signal. subnames and EAC record-editing delegation proven on-chain (the delegated trader key wrote its own `status` record); Uniswap v3 pool created + seeded + swapped on Base Sepolia (1 USDC → 90.6611 SAFAR). Dashboard built.

## Agent core (Day 2)
The decision loop in `src/` runs **observe → reason → guardrails → execute → log**:

- `src/market.mjs` — observer: live WHBAR/USDC pool reads from the keyless SaucerSwap testnet REST API, plus a deterministic seeded price walk for dry-runs.
- `src/indicators.mjs` — EMA crossover, realised volatility, treasury balance drift.
- `src/llm.mjs` — rationale text only (any OpenAI-compatible endpoint via `LLM_*` in `.env`; marked template fallback when no key is set). The LLM never executes anything.
- `src/guardrails.mjs` — deterministic vetting of every proposal: pair allowlist, per-trade cap (min of 10% of treasury and a $50 hard cap), daily loss cap, slippage cap. Rejections are logged with reasons — the demo deliberately shows one approved trade and one guardrail-blocked trade.
- `src/executor.mjs` — SaucerSwap execution. The official plugin's quote route turned out to be dead upstream (API drift), so live execution goes through `src/saucerswap-v2.mjs`: a direct `exactInputSingle` call to the SaucerSwap V2 router (`0.0.1414040`, pool `0.0.9283328`). Paper fills while `EXECUTION_ENABLED` is off.
- `src/auditlog.mjs` + `src/hcs.mjs` — every cycle is written to the HCS topic (0.0.11711462) via the Hiero SDK and mirrored to `logs/audit.jsonl` in the same shape, so the dashboard feed format works before and after the topic exists.

Run it: `npm run agent:dry-run` (3 cycles incl. a forced oversize proposal that the guardrails reject). Live pool reads: add `--live-reads`.

## Layout
- `src/` — agent core (observer → reason → guardrails → execute → log)
- `scripts/` — one-off setup scripts (topic creation, SaucerSwap live/direct swap tests, ENS registration)
- `.env.example` — every key/config the build needs (real values live only in `.env`, mode 600, never committed)
