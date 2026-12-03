// Day-2 live test — first REAL SaucerSwap testnet path for ARUS.
// 1) Quote 1 HBAR → testnet USDC (0.0.5449) via the official plugin tool.
// 2) If the quote succeeds, execute the tiny swap through the same tool.
// The SaucerSwap API key is still missing (SAUCERSWAP_API_KEY empty): if the
// API gates the quote, this script stops and reports the exact gate instead
// of attempting the swap.
import { getConfig } from '../src/config.mjs';
import { hederaClient } from '../src/hcs.mjs';

const cfg = getConfig();
process.env.SAUCERSWAP_NETWORK = 'testnet';

const { HederaAgentAPI } = await import('@hashgraph/hedera-agent-kit');
const { saucerswapPlugin } = await import('hak-saucerswap-plugin');

const client = hederaClient(cfg);
const context = {
  accountId: cfg.hedera.accountId,
  mode: 'autonomous',
  pluginConfig: { saucerswap: { network: 'testnet', baseUrl: 'https://test-api.saucerswap.finance' } },
};
const tools = saucerswapPlugin.tools(context);
const api = new HederaAgentAPI(client, context, tools);
console.log('tools:', api.listTools().map(t => t.method).join(', '));

const bal = async () => {
  const r = await (await fetch(`${cfg.hedera.mirrorUrl}/api/v1/accounts/${cfg.hedera.accountId}`)).json();
  const usdc = r.balance.tokens.find(t => t.token_id === '0.0.5449');
  return { hbar: r.balance.balance / 1e8, usdc: usdc ? usdc.balance / 1e6 : 0 };
};
console.log('balance before:', JSON.stringify(await bal()));

const quoteArgs = { fromToken: 'HBAR', toToken: '0.0.5449', amount: '1' };
let quote;
try {
  quote = await api.run('saucerswap_get_swap_quote', quoteArgs);
  console.log('QUOTE RESPONSE:', String(quote).slice(0, 600));
  if (String(quote).includes('"success":false')) {
    console.log('RESULT: quote path failed — swap NOT attempted.');
    process.exit(0);
  }
} catch (e) {
  console.log('QUOTE FAILED:', e.message?.slice(0, 600));
  console.log('RESULT: quote path is gated (see error above) — swap NOT attempted.');
  process.exit(0);
}

try {
  const swap = await api.run('saucerswap_swap_tokens', quoteArgs);
  console.log('SWAP RESULT:', String(swap).slice(0, 800));
} catch (e) {
  console.log('SWAP FAILED:', e.message?.slice(0, 800));
}
console.log('balance after:', JSON.stringify(await bal()));
client.close();
