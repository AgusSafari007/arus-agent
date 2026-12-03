// Fallback real-swap path — bypasses the plugin's (currently 404) API quote
// route and calls the SaucerSwap V1 router contract 0.0.19264 directly with
// the Hiero SDK: swapExactHBARForTokens, 1 HBAR → testnet USDC 0.0.5449.
// Steps: associate USDC → read live pool reserves (keyless REST) for the
// min-out → execute → verify balances on the mirror node.
import { TokenAssociateTransaction, ContractExecuteTransaction, ContractFunctionParameters, Hbar } from '@hiero-ledger/sdk';
import { getConfig } from '../src/config.mjs';
import { hederaClient } from '../src/hcs.mjs';
import { fetchLivePool } from '../src/market.mjs';

const cfg = getConfig();
const client = hederaClient(cfg);
const USDC = '0.0.5449';
const ROUTER_V1 = '0.0.19264';
const evmOf = (id) => '0x' + Number(id.split('.')[2]).toString(16).padStart(40, '0');

try {
  // 1) Associate USDC (idempotent-ish: a duplicate association errors, catch it)
  try {
    const assoc = await new TokenAssociateTransaction().setAccountId(cfg.hedera.accountId).setTokenIds([USDC]).execute(client);
    const r = await assoc.getReceipt(client);
    console.log('associate USDC:', r.status.toString());
  } catch (e) {
    console.log('associate USDC skipped/failed:', String(e.message || e).slice(0, 160));
  }

  // 2) Expected out from live reserves; min-out at 92% (testnet pool, tiny size)
  const pool = await fetchLivePool(cfg);
  const expectedUsdc = 1 * pool.price; // 1 HBAR
  const minOut = Math.floor(expectedUsdc * 0.92 * 1e6); // USDC 6dp
  console.log(`pool ${pool.poolContractId} price $${pool.price.toFixed(5)}/HBAR → expected ≈ ${expectedUsdc.toFixed(4)} USDC, minOut ${minOut}`);

  // 3) Execute the swap on the V1 router
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const params = new ContractFunctionParameters()
    .addUint256(minOut)
    .addAddressArray([evmOf('0.0.15058'), evmOf(USDC)])
    .addAddress(process.env.HEDERA_EVM_ADDRESS)
    .addUint256(deadline);
  const tx = await new ContractExecuteTransaction()
    .setContractId(ROUTER_V1)
    .setGas(300_000)
    .setPayableAmount(Hbar.fromTinybars(100_000_000)) // 1 HBAR
    .setFunction('swapExactHBARForTokens', params)
    .execute(client);
  const receipt = await tx.getReceipt(client);
  console.log('swap tx:', tx.transactionId.toString(), 'status:', receipt.status.toString());
  console.log('hashscan: https://hashscan.io/testnet/transaction/' + tx.transactionId.toString().replace('@', '-').replace(/\./g, '-'));
} finally {
  client.close();
}

const r = await (await fetch(`${cfg.hedera.mirrorUrl}/api/v1/accounts/${cfg.hedera.accountId}`)).json();
const usdc = r.balance.tokens.find(t => t.token_id === USDC);
console.log('balance after: HBAR', r.balance.balance / 1e8, '| USDC', usdc ? usdc.balance / 1e6 : 0);
