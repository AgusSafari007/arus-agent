// ARUS config — loads build/.env (never prints secrets) + guardrail policy.
import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function loadEnv() {
  const path = join(root, '.env');
  if (existsSync(path)) {
    for (const line of readFileSync(path, 'utf8').split('\n')) {
      const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
    }
  }
  return process.env;
}

export function getConfig(env = loadEnv()) {
  return {
    root,
    hedera: {
      network: env.HEDERA_NETWORK || 'testnet',
      accountId: env.HEDERA_ACCOUNT_ID || '',
      mirrorUrl: env.HEDERA_MIRROR_URL || 'https://testnet.mirrornode.hedera.com',
      // Execution is gated OFF until the Hedera account exists AND the
      // operator explicitly flips EXECUTION_ENABLED=true in .env.
      executionEnabled: env.EXECUTION_ENABLED === 'true',
    },
    saucerswap: {
      apiKeyPresent: Boolean(env.SAUCERSWAP_API_KEY),
      restBase: 'https://test-api.saucerswap.finance',
    },
    hcs: { topicId: env.HCS_TOPIC_ID || '' },
    llm: {
      baseUrl: env.LLM_BASE_URL || '',
      apiKey: env.LLM_API_KEY || '',
      model: env.LLM_MODEL || '',
    },
    // Deterministic guardrail policy (PLAN.md §2.2). All amounts in USD terms.
    guardrails: {
      pairAllowlist: ['WHBAR/USDC'],
      maxTradePctOfTreasury: 0.10, // a single trade may use at most 10% of treasury
      maxTradeUsdHardCap: 50,      // absolute ceiling per trade, whatever the treasury
      dailyLossCapUsd: 25,         // loop halts for the day once realised+paper loss hits this
      maxSlippageBps: 100,         // reject if expected slippage > 1%
    },
  };
}

export function executionGate(cfg) {
  if (!cfg.hedera.accountId) return { open: false, reason: 'no Hedera account yet (HEDERA_ACCOUNT_ID empty — faucet step pending)' };
  if (!cfg.hedera.executionEnabled) return { open: false, reason: 'EXECUTION_ENABLED is not true in .env' };
  // Day 3: execution goes DIRECTLY against the SaucerSwap V2 router
  // (src/saucerswap-v2.mjs) — no plugin and no API key involved, so the key
  // is no longer part of the gate. (The plugin's API quote route is dead on
  // the live testnet API; see ../STATUS.md.)
  return { open: true, reason: 'account present + execution enabled (direct V2 router path)' };
}
