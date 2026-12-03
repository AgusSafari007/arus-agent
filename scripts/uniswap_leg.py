#!/usr/bin/env python3
"""ARUS — Uniswap v3 leg on Base Sepolia (Day 3), own implementation.

Uses the CANONICAL Uniswap v3 deployment on Base Sepolia (verified on-chain
2026-12-03: factory code + feeAmountTickSpacing(3000)=60):
  Factory   0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24
  NPM       0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2
  Router02  0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4
  QuoterV2  0xC5290058841028F1614F3A6F0F5816cAd0df5E27
Pool: MockUSDC (Inco test token, public mint, 6dp) / SAFAR (Kenomic testnet
token, 18dp), fee 3000, seeded by us at 1 USDC = 100 SAFAR with
10 USDC + 1,000 SAFAR of full-range liquidity. Then ONE small swap through
the executor path: 1 USDC -> SAFAR via SwapRouter02.exactInputSingle,
quoted first on QuoterV2. Signer = airdrop wallet (build/.env
BASE_SEPOLIA_PRIVATE_KEY), read in-memory only. Result JSON is written to
stdout and to logs/uniswap-leg-result.json for the HCS logging step.
Gas: eth_estimateGas x1.15, always.
"""
import json, os, subprocess, sys, time

RPC = "https://base-sepolia-rpc.publicnode.com"
CHAIN = 84532
BUILD = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(BUILD, ".env")

FACTORY = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24"
NPM = "0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2"
ROUTER = "0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4"
QUOTER = "0xC5290058841028F1614F3A6F0F5816cAd0df5E27"
USDC = "0xe29d70400026d77a790a8e483168b94d6e36424f"   # Mock USDC (token0)
SAFAR = "0xF7D91Ce9c233A7D801F74e0aFcA31dcbC41504b7"  # SAFAR (token1)
FEE = 3000
SQRT_PRICE_X96 = (10 ** 7) << 96  # price_raw = 1e14 SAFAR-raw per USDC-raw (1 USDC = 100 SAFAR)

from eth_account import Account
from eth_abi import encode as abi_encode, decode as abi_decode
from eth_utils import keccak, to_checksum_address


def rpc(method, params):
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params})
    for attempt in range(4):
        out = subprocess.run(["curl", "-s", "--max-time", "30", RPC,
                              "-H", "Content-Type: application/json", "-d", payload],
                             capture_output=True, text=True)
        try:
            r = json.loads(out.stdout)
            if "error" in r:
                raise RuntimeError(f"{method} error: {r['error']}")
            return r["result"]
        except Exception:
            if attempt == 3:
                raise
            time.sleep(2)


def load_env():
    env = {}
    for line in open(ENV_PATH):
        m = line.strip().split("=", 1)
        if len(m) == 2:
            env[m[0]] = m[1]
    return env


def selector(sig):
    return keccak(text=sig)[:4]


def call(to, data, frm=None):
    p = {"to": to_checksum_address(to), "data": "0x" + data.hex()}
    if frm:
        p["from"] = frm
    return rpc("eth_call", [p, "latest"])


def send(acct, to, data=b"", value=0):
    to = to_checksum_address(to)
    nonce = int(rpc("eth_getTransactionCount", [acct.address, "pending"]), 16)
    txobj = {"from": acct.address, "to": to, "data": "0x" + data.hex(), "value": hex(value)}
    est = int(rpc("eth_estimateGas", [txobj]), 16)
    gas = int(est * 1.15) + 10_000
    gas_price = int(rpc("eth_gasPrice", []), 16)
    tx = {"chainId": CHAIN, "nonce": nonce, "to": to, "value": value, "gas": gas,
          "maxFeePerGas": max(gas_price * 3, 2_000_000), "maxPriorityFeePerGas": max(gas_price, 1_000_000),
          "data": data, "accessList": []}
    signed = acct.sign_transaction(tx)
    raw = signed.raw_transaction.hex()
    txh = rpc("eth_sendRawTransaction", ["0x" + raw if not raw.startswith("0x") else raw])
    for _ in range(40):
        time.sleep(3)
        rc = rpc("eth_getTransactionReceipt", [txh])
        if rc:
            return txh, rc
    raise RuntimeError(f"tx {txh} not mined in time")


def must_send(acct, to, data, label):
    txh, rc = send(acct, to, data)
    st = int(rc["status"], 16)
    print(f"{label}: {txh} status {st}")
    if st != 1:
        raise RuntimeError(f"{label} failed on-chain")
    return txh


def balance_of(token, who):
    out = call(token, selector("balanceOf(address)") + abi_encode(["address"], [who]))
    return int(out, 16)


def allowance(token, owner, spender):
    out = call(token, selector("allowance(address,address)") +
               abi_encode(["address", "address"], [owner, spender]))
    return int(out, 16)


def approve_if_needed(acct, token, spender, amount, txs, label):
    if allowance(token, acct.address, spender) < amount:
        data = selector("approve(address,uint256)") + abi_encode(["address", "uint256"], [spender, amount])
        txs[label] = must_send(acct, token, data, label)


def main():
    env = load_env()
    key = env.get("BASE_SEPOLIA_PRIVATE_KEY") or ""
    if not key.strip():
        # build/.env's BASE_SEPOLIA_PRIVATE_KEY is an empty placeholder; the
        # airdrop wallet key lives in its own secrets file (never printed).
        s = json.load(open(os.path.expanduser("~/workspace/airdrop-wallet/secrets.json")))
        key = s["private_key"]
    acct = Account.from_key(key)
    print("signer:", acct.address)
    assert acct.address.lower() == "0xf845d4f1c05d480a0b6fe339de1e0f299b65ea72", "unexpected signer"
    txs = {}
    result = {"venue": "uniswap-v3", "chain": "base-sepolia", "chainId": CHAIN,
              "factory": FACTORY, "router": ROUTER, "fee": FEE}

    # ---- pool: create + initialize if necessary ----
    out = call(FACTORY, selector("getPool(address,address,uint24)") +
               abi_encode(["address", "address", "uint24"], [USDC, SAFAR, FEE]))
    pool = to_checksum_address("0x" + out[26:66])
    print("pool:", pool)
    result["pool"] = pool
    if pool == "0x0000000000000000000000000000000000000000":
        data = (selector("createAndInitializePoolIfNecessary(address,address,uint24,uint160)") +
                abi_encode(["address", "address", "uint24", "uint160"], [USDC, SAFAR, FEE, SQRT_PRICE_X96]))
        txs["create_pool"] = must_send(acct, NPM, data, "createAndInitializePoolIfNecessary")
        out = call(FACTORY, selector("getPool(address,address,uint24)") +
                   abi_encode(["address", "address", "uint24"], [USDC, SAFAR, FEE]))
        pool = to_checksum_address("0x" + out[26:66])
        result["pool"] = pool
        print("pool created:", pool)

    # ---- seed liquidity (skip if the pool already has liquidity) ----
    liq_out = call(pool, selector("liquidity()"))
    liquidity = int(liq_out, 16)
    print("pool liquidity:", liquidity)
    if liquidity == 0:
        amt0, amt1 = 10_000_000, 1000 * 10 ** 18  # 10 USDC + 1,000 SAFAR
        approve_if_needed(acct, USDC, NPM, amt0, txs, "approve_usdc_npm")
        approve_if_needed(acct, SAFAR, NPM, amt1, txs, "approve_safar_npm")
        deadline = int(time.time()) + 1200
        mint_params = (USDC, SAFAR, FEE, -887220, 887220, amt0, amt1,
                       int(amt0 * 0.9), int(amt1 * 0.9), acct.address, deadline)
        data = (selector("mint((address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256))") +
                abi_encode(["(address,address,uint24,int24,int24,uint256,uint256,uint256,uint256,address,uint256)"],
                           [mint_params]))
        txs["mint_liquidity"] = must_send(acct, NPM, data, "mint full-range liquidity")
        result["seeded"] = {"usdc": "10", "safar": "1000", "price": "1 USDC = 100 SAFAR"}
    else:
        result["seeded"] = "already liquid"

    # ---- quote + one small swap through the executor path (1 USDC -> SAFAR) ----
    amount_in = 1_000_000  # 1 USDC
    q = call(QUOTER, selector("quoteExactInputSingle((address,address,uint256,uint24,uint160))") +
             abi_encode(["(address,address,uint256,uint24,uint160)"], [(USDC, SAFAR, amount_in, FEE, 0)]),
             acct.address)
    amount_out, *_ = abi_decode(["uint256", "uint160", "uint32", "uint256"], bytes.fromhex(q[2:]))
    print(f"quote: 1 USDC -> {amount_out / 1e18:.4f} SAFAR")
    min_out = int(amount_out * 0.95)
    safar_before = balance_of(SAFAR, acct.address)
    approve_if_needed(acct, USDC, ROUTER, amount_in, txs, "approve_usdc_router")
    swap_params = (USDC, SAFAR, FEE, acct.address, amount_in, min_out, 0)
    data = (selector("exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))") +
            abi_encode(["(address,address,uint24,address,uint256,uint256,uint160)"], [swap_params]))
    txs["swap"] = must_send(acct, ROUTER, data, "exactInputSingle 1 USDC -> SAFAR")
    safar_after = balance_of(SAFAR, acct.address)
    got = safar_after - safar_before
    print(f"swap filled: +{got / 1e18:.4f} SAFAR")
    result.update({
        "swapTx": txs["swap"],
        "amountIn": "1 USDC (Mock, Base Sepolia)",
        "quotedOut": f"{amount_out / 1e18:.4f} SAFAR",
        "amountOut": f"{got / 1e18:.4f} SAFAR",
        "basescanUrl": f"https://sepolia.basescan.org/tx/{txs['swap']}",
        "txs": txs,
    })
    out_path = os.path.join(BUILD, "logs", "uniswap-leg-result.json")
    json.dump(result, open(out_path, "w"), indent=1)
    print(json.dumps(result, indent=1))


if __name__ == "__main__":
    main()
