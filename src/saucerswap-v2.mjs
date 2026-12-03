// SaucerSwap V2 (Uniswap V3 fork) — DIRECT router integration, Hedera testnet.
// Bypasses the plugin's dead API quote route entirely (see ../STATUS.md Day 2):
// the live testnet V2 router 0.0.1414040 is the original Uniswap V3
// SwapRouter (bytecode-verified selectors: exactInputSingle WITH deadline
// 0x414bf389, exactInput 0xc04b8d59, refundETH present, factory() →
// 0.0.1197294). The liquid WHBAR/USDC V2 pool is the factory's fee-3000 pool
// 0.0.9283328 (token0 = USDC 0.0.5449, token1 = WHBAR 0.0.15058, live
// slot0 + liquidity). NOTE: 0.0.2661044 is the V1 pair, not the V2 pool.
//
// Swap path for HBAR → USDC: exactInputSingle with tokenIn = WHBAR and the
// HBAR amount attached as payable value (PeripheryPayments wraps it into
// WHBAR inside the router). USDC → HBAR uses an HTS approve + non-payable
// exactInputSingle.

import { ContractExecuteTransaction, ContractCallQuery, ContractFunctionParameters, Hbar } from '@hiero-ledger/sdk';
import { Interface, AbiCoder } from 'ethers';
import { hederaClient } from './hcs.mjs';

export const V2 = {
  routerId: '0.0.1414040',
  routerEvm: '0x0000000000000000000000000000000000159398',
  factoryId: '0.0.1197294',
  poolId: '0.0.9283328',
  poolEvm: '0x914b98992d7ed602d1f5d9084ece8160fc0e741a',
  whbarId: '0.0.15058',
  whbarEvm: '0x0000000000000000000000000000000000003ad2',
  usdcId: '0.0.5449',
  usdcEvm: '0x0000000000000000000000000000000000001549',
  fee: 3000, // 0.3% tier — the liquid pool
};

const ROUTER_ABI = [
  'function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
];
const POOL_ABI = ['function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)'];
const routerIface = new Interface(ROUTER_ABI);
const poolIface = new Interface(POOL_ABI);
const coder = AbiCoder.defaultAbiCoder();

const idToEvm = (id) => '0x' + BigInt(id.split('.')[2]).toString(16).padStart(40, '0');

/** Live V2 price from the pool's slot0. token0 = USDC (6dp), token1 = WHBAR (8dp). */
export async function fetchV2Price(cfg, env = process.env) {
  const client = hederaClient(cfg, env);
  try {
    const out = await new ContractCallQuery()
      .setContractId(V2.poolId)
      .setGas(100_000)
      .setFunction('slot0')
      .execute(client);
    const raw = out.asBytes();
    const [sqrtPriceX96, tick] = poolIface.decodeFunctionResult('slot0', raw);
    const sqrt = Number(sqrtPriceX96) / 2 ** 96;
    const rawPrice = sqrt * sqrt; // WHBAR raw (token1) per USDC raw (token0)
    // 1 HBAR = 1e8 WHBAR raw = 1e8/rawPrice USDC raw = (100/rawPrice) USDC human
    const priceUsdPerHbar = 100 / rawPrice;
    return { sqrtPriceX96: sqrtPriceX96.toString(), tick: Number(tick), priceUsdPerHbar };
  } finally {
    client.close();
  }
}

/** Expected USDC raw out (6dp) for an HBAR input in tinybars, at slot0 price. */
export function expectedUsdcOut(tinybarsIn, priceUsdPerHbar) {
  return Math.floor((tinybarsIn / 1e8) * priceUsdPerHbar * 1e6);
}

async function accountBalances(cfg) {
  const r = await (await fetch(`${cfg.hedera.mirrorUrl}/api/v1/accounts/${cfg.hedera.accountId}`)).json();
  const tok = Object.fromEntries((r.balance.tokens || []).map(t => [t.token_id, t.balance]));
  return { hbarTinybars: r.balance.balance, usdcRaw: tok[V2.usdcId] ?? 0, whbarRaw: tok[V2.whbarId] ?? 0 };
}

/** Mirror balances lag the network receipt by a few seconds — poll briefly. */
async function balancesAfter(cfg, before, key) {
  let after = await accountBalances(cfg);
  for (let i = 0; i < 9 && after[key] === before[key]; i++) {
    await new Promise(r => setTimeout(r, 2000));
    after = await accountBalances(cfg);
  }
  return after;
}

function encodeExactInputSingle({ tokenIn, tokenOut, recipient, deadline, amountIn, amountOutMinimum }) {
  const data = routerIface.encodeFunctionData('exactInputSingle', [{
    tokenIn, tokenOut, fee: V2.fee, recipient, deadline,
    amountIn, amountOutMinimum, sqrtPriceLimitX96: 0n,
  }]);
  return Buffer.from(data.slice(2), 'hex');
}

/**
 * Execute a real HBAR → USDC swap on the V2 router (payable path).
 * opts: { hbar: number (human HBAR), slippageBps: number }
 * Returns { txId, status, amountOutRaw, amountOutUsdc, priceUsdPerHbar, hashScanUrl }.
 */
export async function swapHbarForUsdc(cfg, { hbar, slippageBps = 500 }, env = process.env) {
  const { priceUsdPerHbar } = await fetchV2Price(cfg, env);
  const tinybars = Math.round(hbar * 1e8);
  const expected = expectedUsdcOut(tinybars, priceUsdPerHbar);
  const minOut = Math.floor(expected * (1 - slippageBps / 10_000));
  const before = await accountBalances(cfg);
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const calldata = encodeExactInputSingle({
    tokenIn: V2.whbarEvm, tokenOut: V2.usdcEvm, recipient: env.HEDERA_EVM_ADDRESS,
    deadline, amountIn: BigInt(tinybars), amountOutMinimum: BigInt(minOut),
  });
  const client = hederaClient(cfg, env);
  let txId, status;
  try {
    const tx = await new ContractExecuteTransaction()
      .setContractId(V2.routerId)
      .setGas(1_200_000)
      .setPayableAmount(Hbar.fromTinybars(tinybars))
      .setFunctionParameters(calldata)
      .execute(client);
    txId = tx.transactionId.toString();
    const receipt = await tx.getReceipt(client);
    status = receipt.status.toString();
  } finally {
    client.close();
  }
  const after = await balancesAfter(cfg, before, 'usdcRaw');
  const amountOutRaw = after.usdcRaw - before.usdcRaw;
  return {
    txId, status,
    amountInTinybars: tinybars,
    expectedUsdcRaw: expected,
    minOutRaw: minOut,
    amountOutRaw,
    amountOutUsdc: amountOutRaw / 1e6,
    priceUsdPerHbar,
    hashScanUrl: 'https://hashscan.io/testnet/transaction/' + txId.replace('@', '-').replace(/\./g, '-'),
  };
}

/**
 * Execute a real USDC → HBAR swap on the V2 router (approve + non-payable).
 * The HBAR output is unwrapped by the router to native HBAR for the recipient.
 * opts: { usdcRaw: number (6dp), slippageBps: number }
 */
export async function swapUsdcForHbar(cfg, { usdcRaw, slippageBps = 500 }, env = process.env) {
  const { priceUsdPerHbar } = await fetchV2Price(cfg, env);
  const expectedTinybars = Math.floor((usdcRaw / 1e6) / priceUsdPerHbar * 1e8);
  const minOut = Math.floor(expectedTinybars * (1 - slippageBps / 10_000));
  const before = await accountBalances(cfg);
  const client = hederaClient(cfg, env);
  let txId, status;
  try {
    // HTS approve: call approve(spender, amount) on the USDC token contract.
    const approveParams = new ContractFunctionParameters()
      .addAddress(V2.routerEvm)
      .addUint256(usdcRaw);
    const ap = await new ContractExecuteTransaction()
      .setContractId(V2.usdcId)
      .setGas(200_000)
      .setFunction('approve', approveParams)
      .execute(client);
    await ap.getReceipt(client);
    const deadline = Math.floor(Date.now() / 1000) + 600;
    const calldata = encodeExactInputSingle({
      tokenIn: V2.usdcEvm, tokenOut: V2.whbarEvm, recipient: env.HEDERA_EVM_ADDRESS,
      deadline, amountIn: BigInt(usdcRaw), amountOutMinimum: BigInt(minOut),
    });
    const tx = await new ContractExecuteTransaction()
      .setContractId(V2.routerId)
      .setGas(1_200_000)
      .setFunctionParameters(calldata)
      .execute(client);
    txId = tx.transactionId.toString();
    const receipt = await tx.getReceipt(client);
    status = receipt.status.toString();
  } finally {
    client.close();
  }
  const after = await balancesAfter(cfg, before, 'hbarTinybars');
  return {
    txId, status,
    amountInUsdcRaw: usdcRaw,
    expectedTinybars,
    minOutTinybars: minOut,
    hbarDeltaTinybars: after.hbarTinybars - before.hbarTinybars,
    priceUsdPerHbar,
    hashScanUrl: 'https://hashscan.io/testnet/transaction/' + txId.replace('@', '-').replace(/\./g, '-'),
  };
}

export { idToEvm, coder };
