#!/usr/bin/env python3
"""ARUS — ENSv2 registration of arusmarkets.eth on Sepolia, own implementation.

Flow (mirrors the ENSv2 contracts-v2 deployment of 2026-10-01):
  fund agent (from airdrop wallet) -> MockUSDC mint -> approve ->
  makeCommitment/commit -> wait >=60s -> deploy OwnedResolver via
  VerifiableFactory.deployProxy -> register -> verify findOwner.

Keys are read in-memory only (airdrop: ~/workspace/airdrop-wallet/secrets.json;
agent: build/.env AGENT_EVM_PRIVATE_KEY) and never printed. The commit secret
is generated here and persisted to build/.env (ENS_COMMIT_SECRET) before the
commit tx is broadcast.
"""
import json, os, subprocess, sys, time

RPC = "https://ethereum-sepolia-rpc.publicnode.com"
CHAIN = 11155111
BUILD = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(BUILD, ".env")

REGISTRAR = "0xf633e7FC17e2bbE0D0965D18ec1821dcB754a3d3"
ETH_REGISTRY = "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4"
FACTORY = "0xDa70306C98E97eCe36F997a21368e53298572991"
RESOLVER_IMPL = "0x115eb53F0c60696633855F90b138178Fb40b2b2C"
MOCK_USDC = "0x240b0316Df57887DBBE58b586508b19e633a14aa"
LABEL = "arusmarkets"
DURATION = 31_536_000
ZERO_ADDR = "0x" + "00" * 20
ZERO32 = b"\x00" * 32
ALL_ROLES = int("1111" * 16, 16)  # 0x1111...1111 (64 nibbles)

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


def set_env(key, value):
    lines = open(ENV_PATH).read().splitlines()
    done = False
    for i, line in enumerate(lines):
        if line.startswith(key + "="):
            lines[i] = f"{key}={value}"
            done = True
    if not done:
        lines.append(f"{key}={value}")
    open(ENV_PATH, "w").write("\n".join(lines) + "\n")
    os.chmod(ENV_PATH, 0o600)


def selector(sig):
    return keccak(text=sig)[:4]


def call(to, data, frm=None):
    p = {"to": to, "data": "0x" + data.hex()}
    if frm:
        p["from"] = frm
    return rpc("eth_call", [p, "latest"])


def send(acct, to, data=b"", value=0, gas_hint=None, max_fee=500_000_000):
    nonce = int(rpc("eth_getTransactionCount", [acct.address, "pending"]), 16)
    # ALWAYS estimate: Sepolia's current gas schedule repriced execution
    # (0-value self-transfer = 12,000; value transfer to an empty account
    # ~207k; textbook 21,000 limits run out of gas — the Day-1/Day-2 lesson).
    txobj = {"from": acct.address, "to": to, "data": "0x" + data.hex(), "value": hex(value)}
    try:
        est = int(rpc("eth_estimateGas", [txobj]), 16)
        gas = int(est * 1.15) + 10_000
    except Exception as e:
        if gas_hint is None:
            raise
        print(f"  estimateGas failed ({str(e)[:100]}), using hint {gas_hint}")
        gas = gas_hint
    # Sepolia base fee is ~20 wei; even a 0.5 gwei cap is ~25x headroom while
    # keeping the node's value+gas*maxFee pre-check within our small balances.
    tx = {"chainId": CHAIN, "nonce": nonce, "to": to, "value": value, "gas": gas,
          "maxFeePerGas": max_fee, "maxPriorityFeePerGas": 50_000_000,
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


def status(rc):
    return int(rc["status"], 16)


def main():
    env = load_env()
    agent = Account.from_key(env["AGENT_EVM_PRIVATE_KEY"])
    print("agent:", agent.address)

    # ---------- read-only checks ----------
    avail = call(REGISTRAR, selector("isAvailable(string)") + abi_encode(["string"], [LABEL]), agent.address)
    print("isAvailable:", abi_decode(["bool"], bytes.fromhex(avail[2:]))[0])
    price = call(REGISTRAR, selector("getRegisterPrice(string,uint64,address)") +
                 abi_encode(["string", "uint64", "address"], [LABEL, DURATION, MOCK_USDC]), agent.address)
    base, premium = abi_decode(["uint256", "uint256"], bytes.fromhex(price[2:]))
    total = base + premium
    print(f"price: base {base} premium {premium} total {total} (MockUSDC 6dp)")

    agent_bal = int(rpc("eth_getBalance", [agent.address, "latest"]), 16)
    print("agent Sepolia balance:", agent_bal / 1e18)

    # ---------- funding from the airdrop wallet ----------
    if agent_bal < 400_000_000_000_000:  # < 0.0004 ETH
        s = json.load(open(os.path.expanduser("~/workspace/airdrop-wallet/secrets.json")))
        funder = Account.from_key(s["private_key"])
        fbal = int(rpc("eth_getBalance", [funder.address, "latest"]), 16)
        amount = min(800_000_000_000_000, fbal - 150_000_000_000_000)
        print(f"funding agent with {amount/1e18} ETH from airdrop wallet (bal {fbal/1e18})")
        txh, rc = send(funder, agent.address, b"", amount)
        print("fund tx:", txh, "status:", status(rc))
        if status(rc) != 1:
            sys.exit("funding failed — aborting")
        agent_bal = int(rpc("eth_getBalance", [agent.address, "latest"]), 16)
        print("agent balance now:", agent_bal / 1e18)

    # ---------- resolver prediction ----------
    pl = call(FACTORY, selector("proxyLogic()"), agent.address)
    proxy_logic = "0x" + pl[26:66]
    owned_id = keccak(text="OwnedResolver")
    salt = int.from_bytes(keccak(abi_encode(["bytes32", "address", "uint256"],
                                            [owned_id, agent.address, 0])), "big")
    outer_salt = keccak(abi_encode(["address", "uint256"], [agent.address, salt]))
    init_code = (bytes.fromhex("3d604d80600a3d3981f3363d3d373d3d3d363d73") +
                 bytes.fromhex(proxy_logic[2:]) +
                 bytes.fromhex("5af43d82803e903d91602b57fd5bf3") + outer_salt)
    resolver = to_checksum_address(keccak(b"\xff" + bytes.fromhex(FACTORY[2:]) +
                                          outer_salt + keccak(init_code))[12:].hex())
    print("predicted resolver:", resolver, "| proxyLogic:", proxy_logic)
    code = rpc("eth_getCode", [resolver, "latest"])
    resolver_deployed = code != "0x"
    print("resolver already deployed:", resolver_deployed)

    # ---------- secret ----------
    if env.get("ENS_COMMIT_SECRET"):
        secret = bytes.fromhex(env["ENS_COMMIT_SECRET"].removeprefix("0x"))
        print("reusing stored ENS_COMMIT_SECRET")
    else:
        secret = os.urandom(32)
        set_env("ENS_COMMIT_SECRET", "0x" + secret.hex())
        print("new ENS_COMMIT_SECRET generated and stored in .env")

    # ---------- MockUSDC mint + approve ----------
    usdc_bal = call(MOCK_USDC, selector("balanceOf(address)") + abi_encode(["address"], [agent.address]), agent.address)
    usdc_bal = abi_decode(["uint256"], bytes.fromhex(usdc_bal[2:]))[0]
    print("MockUSDC balance:", usdc_bal)
    if usdc_bal < total:
        data = selector("mint(address,uint256)") + abi_encode(["address", "uint256"], [agent.address, 10_000_000])
        sim = call(MOCK_USDC, data, agent.address)  # reverts here if mint is not public
        txh, rc = send(agent, MOCK_USDC, data)
        print("mint tx:", txh, "status:", status(rc))
    allowance = call(MOCK_USDC, selector("allowance(address,address)") +
                     abi_encode(["address", "address"], [agent.address, REGISTRAR]), agent.address)
    allowance = abi_decode(["uint256"], bytes.fromhex(allowance[2:]))[0]
    if allowance < total:
        data = selector("approve(address,uint256)") + abi_encode(["address", "uint256"], [REGISTRAR, total])
        txh, rc = send(agent, MOCK_USDC, data)
        print("approve tx:", txh, "status:", status(rc))

    # ---------- commit ----------
    commitment = call(REGISTRAR, selector("makeCommitment(string,address,bytes32,address,address,uint64,bytes32)") +
                      abi_encode(["string", "address", "bytes32", "address", "address", "uint64", "bytes32"],
                                 [LABEL, agent.address, secret, ZERO_ADDR, resolver, DURATION, ZERO32]), agent.address)
    print("commitment:", commitment)
    data = selector("commit(bytes32)") + abi_encode(["bytes32"], [bytes.fromhex(commitment[2:])])
    txh, rc = send(agent, REGISTRAR, data)
    print("commit tx:", txh, "status:", status(rc))
    if status(rc) != 1:
        sys.exit("commit failed — aborting")
    commit_ts = int(rpc("eth_getBlockByNumber", [rc["blockNumber"], False])["timestamp"], 16)

    # ---------- deploy resolver during the 60s wait ----------
    if not resolver_deployed:
        init_data = selector("initialize((address,uint256)[],bytes[])") + abi_encode(
            ["(address,uint256)[]", "bytes[]"], [[(agent.address, ALL_ROLES)], []])
        data = selector("deployProxy(address,uint256,bytes)") + abi_encode(
            ["address", "uint256", "bytes"], [RESOLVER_IMPL, salt, init_data])
        txh, rc = send(agent, FACTORY, data, gas_hint=900_000, max_fee=250_000_000)
        print("deployProxy tx:", txh, "status:", status(rc))
        code = rpc("eth_getCode", [resolver, "latest"])
        print("resolver code now present:", code != "0x")
        set_env("ENS_RESOLVER_ADDRESS", resolver)

    # ---------- wait out MIN_COMMITMENT_AGE ----------
    while time.time() < commit_ts + 75:
        time.sleep(5)
    print("commitment age satisfied")

    # ---------- register ----------
    data = selector("register(string,address,bytes32,address,address,uint64,address,bytes32)") + abi_encode(
        ["string", "address", "bytes32", "address", "address", "uint64", "address", "bytes32"],
        [LABEL, agent.address, secret, ZERO_ADDR, resolver, DURATION, MOCK_USDC, ZERO32])
    txh, rc = send(agent, REGISTRAR, data, gas_hint=900_000, max_fee=250_000_000)
    print("register tx:", txh, "status:", status(rc), "gasUsed:", int(rc["gasUsed"], 16))

    # ---------- verify ----------
    owner = call(ETH_REGISTRY, selector("findOwner(string)") + abi_encode(["string"], [LABEL]), agent.address)
    owner = to_checksum_address("0x" + owner[26:66])
    print("findOwner(arusmarkets):", owner, "| is agent:", owner.lower() == agent.address.lower())
    bal = int(rpc("eth_getBalance", [agent.address, "latest"]), 16)
    print("agent Sepolia balance after:", bal / 1e18)


if __name__ == "__main__":
    main()
