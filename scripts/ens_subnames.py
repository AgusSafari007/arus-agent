#!/usr/bin/env python3
"""ARUS — ENSv2 completion on Sepolia, own implementation (Day 3).

Steps (all idempotent — on-chain state is checked before each tx):
  1. Trader ops key: generate + persist to .env (TRADER_EVM_*), fund from agent.
  2. Deploy the UserRegistry subregistry for arusmarkets.eth via the
     VerifiableFactory (salt = keccak(abi.encode(keccak("UserRegistry"),
     namehash("arusmarkets.eth"), 0))), root grant = agent ALL_ROLES.
  3. ETH registry: setSubregistry(tokenId(arusmarkets), userRegistry).
  4. Deploy a dedicated OwnedResolver for trader.* whose EAC grants are
     agent (admin) + TRADER KEY — the delegation: the trader key can edit
     trader.'s records without holding the parent name.
  5. Register subnames trader / treasury / signal in the UserRegistry.
  6. Set records: parent (agent resolver), trader (agent, then the TRADER
     KEY itself writes `status` — proof of delegation), treasury, signal.
  7. Verify: findOwner per subname + text record read-backs.

Keys are read in-memory only (agent/trader: build/.env; funder top-up:
~/workspace/airdrop-wallet/secrets.json) and never printed. Gas is ALWAYS
eth_estimateGas x1.15 (+10k) — the Day-2 Sepolia repricing lesson.
"""
import json, os, subprocess, sys, time

RPC = "https://ethereum-sepolia-rpc.publicnode.com"
CHAIN = 11155111
BUILD = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ENV_PATH = os.path.join(BUILD, ".env")

ETH_REGISTRY = "0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4"
FACTORY = "0xDa70306C98E97eCe36F997a21368e53298572991"
RESOLVER_IMPL = "0x115eb53F0c60696633855F90b138178Fb40b2b2C"
USERREGISTRY_IMPL = "0x9BD8a88719068D09ecee662f36C0E3856708366a"
ZERO_ADDR = "0x" + "00" * 20
ALL_ROLES = int("1111" * 16, 16)  # 0x1111...1111
# V2_DEFAULT_OWNER_ROLE_BITMAP (ens-cli lib/v2.ts)
def _b(n): return 1 << n
DEFAULT_OWNER_BITMAP = (
    _b(12) | _b(16) | _b(20) | _b(24)
    | (_b(12) << 128) | (_b(16) << 128) | (_b(20) << 128) | (_b(24) << 128)
    | (_b(28) << 128)
)
YEAR = 31_536_000

HEDERA_ACCOUNT = "0.0.11711429"
HCS_TOPIC = "0.0.11711462"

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


def try_call(to, data, frm=None):
    try:
        return call(to, data, frm)
    except Exception:
        return None


def send(acct, to, data=b"", value=0, gas_hint=None, max_fee=20_000_000):
    # Sepolia's actual base fee here is tens of wei (Day-2/3 receipts), so a
    # 0.02-gwei cap still leaves ~500x headroom while keeping the *reserved*
    # cost (gas x cap) affordable for the agent's small testnet balance.
    to = to_checksum_address(to)
    nonce = int(rpc("eth_getTransactionCount", [acct.address, "pending"]), 16)
    txobj = {"from": acct.address, "to": to, "data": "0x" + data.hex(), "value": hex(value)}
    try:
        est = int(rpc("eth_estimateGas", [txobj]), 16)
        gas = int(est * 1.15) + 10_000
    except Exception as e:
        if gas_hint is None:
            raise
        print(f"  estimateGas failed ({str(e)[:100]}), using hint {gas_hint}")
        gas = gas_hint
    tx = {"chainId": CHAIN, "nonce": nonce, "to": to, "value": value, "gas": gas,
          "maxFeePerGas": max_fee, "maxPriorityFeePerGas": 1_000_000,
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


def must_send(acct, to, data, label, **kw):
    txh, rc = send(acct, to, data, **kw)
    ok = status(rc) == 1
    print(f"{label}: {txh} status {status(rc)}")
    if not ok:
        raise RuntimeError(f"{label} failed on-chain")
    return txh


def namehash(name):
    node = b"\x00" * 32
    if name:
        for label in reversed(name.split(".")):
            node = keccak(node + keccak(text=label))
    return node


def labelhash(label):
    return keccak(text=label)


def dns_encode(name):
    out = b""
    for label in name.split("."):
        b = label.encode()
        out += bytes([len(b)]) + b
    return out + b"\x00"


def predict_proxy(deployer, impl_id_text, owner_for_salt, version=0):
    """Mirror of the VerifiableFactory CREATE2 scheme used in ens_register.py."""
    pl = call(FACTORY, selector("proxyLogic()"), deployer)
    proxy_logic = "0x" + pl[26:66]
    impl_id = keccak(text=impl_id_text)
    salt = int.from_bytes(keccak(abi_encode(["bytes32", "address", "uint256"],
                                            [impl_id, owner_for_salt, version])), "big")
    outer_salt = keccak(abi_encode(["address", "uint256"], [deployer, salt]))
    init_code = (bytes.fromhex("3d604d80600a3d3981f3363d3d373d3d3d363d73") +
                 bytes.fromhex(proxy_logic[2:]) +
                 bytes.fromhex("5af43d82803e903d91602b57fd5bf3") + outer_salt)
    addr = to_checksum_address(keccak(b"\xff" + bytes.fromhex(FACTORY[2:]) +
                                      outer_salt + keccak(init_code))[12:].hex())
    return addr, salt


def has_code(addr):
    return rpc("eth_getCode", [addr, "latest"]) != "0x"


def get_state(registry, label):
    any_id = int.from_bytes(labelhash(label), "big")
    out = call(registry, selector("getState(uint256)") + abi_encode(["uint256"], [any_id]))
    st, expiry, owner, token_id, resource = abi_decode(
        ["uint8", "uint64", "address", "uint256", "uint256"], bytes.fromhex(out[2:]))
    return {"status": st, "expiry": expiry, "owner": owner, "tokenId": token_id}


def find_owner(registry, label):
    out = try_call(registry, selector("findOwner(string)") + abi_encode(["string"], [label]))
    if out is None:
        return None
    return to_checksum_address("0x" + out[26:66])


UNIVERSAL_RESOLVER = "0x24e1d8e068620b647ca097f961a61055f4f42d72"


def resolver_text(resolver, name, key):
    # ENSv2 READ profile is node-keyed and only exposed via the Universal
    # Resolver's resolve(bytes,bytes) — text(bytes,string) reverts directly
    # on the OwnedResolver (verified Day 3). Writes stay name-keyed.
    inner = (selector("text(bytes32,string)") +
             abi_encode(["bytes32", "string"], [namehash(name), key]))
    data = (selector("resolve(bytes,bytes)") +
            abi_encode(["bytes", "bytes"], [dns_encode(name), inner]))
    out = try_call(UNIVERSAL_RESOLVER, data)
    if out is None:
        return None
    payload = abi_decode(["bytes", "address"], bytes.fromhex(out[2:]))[0]
    return abi_decode(["string"], payload)[0]


def set_text(acct, resolver, name, key, value, label=None):
    data = (selector("setText(bytes,string,string)") +
            abi_encode(["bytes", "string", "string"], [dns_encode(name), key, value]))
    return must_send(acct, resolver, data, label or f"setText {name} [{key}]")


def main():
    env = load_env()
    agent = Account.from_key(env["AGENT_EVM_PRIVATE_KEY"])
    resolver_a = env["ENS_RESOLVER_ADDRESS"]
    print("agent:", agent.address, "| parent resolver:", resolver_a)
    txs = {}

    # ---------- top up agent if low (from airdrop wallet, estimateGas path) ----------
    agent_bal = int(rpc("eth_getBalance", [agent.address, "latest"]), 16)
    print("agent Sepolia balance:", agent_bal / 1e18)
    if agent_bal < 600_000_000_000_000:
        s = json.load(open(os.path.expanduser("~/workspace/airdrop-wallet/secrets.json")))
        funder = Account.from_key(s["private_key"])
        fbal = int(rpc("eth_getBalance", [funder.address, "latest"]), 16)
        amount = min(200_000_000_000_000, fbal - 50_000_000_000_000)
        if amount > 0:
            txh, rc = send(funder, agent.address, b"", amount)
            print("topup tx:", txh, "status:", status(rc))
            txs["topup"] = txh

    # ---------- 1) trader ops key ----------
    if env.get("TRADER_EVM_PRIVATE_KEY"):
        trader = Account.from_key(env["TRADER_EVM_PRIVATE_KEY"])
        print("trader key exists:", trader.address)
    else:
        trader = Account.create()
        set_env("TRADER_EVM_PRIVATE_KEY", trader.key.hex() if isinstance(trader.key, bytes) else str(trader.key))
        set_env("TRADER_EVM_ADDRESS", trader.address)
        print("trader key generated:", trader.address)
    trader_bal = int(rpc("eth_getBalance", [trader.address, "latest"]), 16)
    if trader_bal < 50_000_000_000_000:
        txh, rc = send(agent, trader.address, b"", 150_000_000_000_000)
        print("fund trader tx:", txh, "status:", status(rc))
        txs["fund_trader"] = txh

    # ---------- 2) UserRegistry for arusmarkets.eth ----------
    current_sub = call(ETH_REGISTRY, selector("getSubregistry(string)") +
                       abi_encode(["string"], ["arusmarkets"]), agent.address)
    current_sub = to_checksum_address("0x" + current_sub[26:66])
    print("current subregistry for arusmarkets:", current_sub)
    if current_sub != ZERO_ADDR:
        user_registry = current_sub
    else:
        # salt per ens-cli defaultUserRegistrySalt(name)
        ur_id = keccak(text="UserRegistry")
        salt = int.from_bytes(keccak(abi_encode(["bytes32", "bytes32", "uint256"],
                                                [ur_id, namehash("arusmarkets.eth"), 0])), "big")
        pl = call(FACTORY, selector("proxyLogic()"), agent.address)
        proxy_logic = "0x" + pl[26:66]
        outer_salt = keccak(abi_encode(["address", "uint256"], [agent.address, salt]))
        init_code = (bytes.fromhex("3d604d80600a3d3981f3363d3d373d3d3d363d73") +
                     bytes.fromhex(proxy_logic[2:]) +
                     bytes.fromhex("5af43d82803e903d91602b57fd5bf3") + outer_salt)
        user_registry = to_checksum_address(keccak(b"\xff" + bytes.fromhex(FACTORY[2:]) +
                                                   outer_salt + keccak(init_code))[12:].hex())
        print("predicted UserRegistry:", user_registry)
        if not has_code(user_registry):
            init_data = (selector("initialize((address,uint256)[])") +
                         abi_encode(["(address,uint256)[]"], [[(agent.address, ALL_ROLES)]]))
            data = (selector("deployProxy(address,uint256,bytes)") +
                    abi_encode(["address", "uint256", "bytes"], [USERREGISTRY_IMPL, salt, init_data]))
            txs["deploy_user_registry"] = must_send(agent, FACTORY, data, "deployProxy UserRegistry", gas_hint=1_200_000)
            print("UserRegistry deployed:", has_code(user_registry))
        # ---------- 3) setSubregistry on the ETH registry ----------
        st = get_state(ETH_REGISTRY, "arusmarkets")
        print("arusmarkets state:", st)
        data = (selector("setSubregistry(uint256,address)") +
                abi_encode(["uint256", "address"], [st["tokenId"], user_registry]))
        txs["set_subregistry"] = must_send(agent, ETH_REGISTRY, data, "setSubregistry")
    set_env("ENS_SUBREGISTRY_ADDRESS", user_registry)

    # ---------- 4) trader OwnedResolver (instance B) with EAC grants ----------
    resolver_b, salt_b = predict_proxy(agent.address, "OwnedResolver", trader.address)
    print("predicted trader resolver:", resolver_b)
    if not has_code(resolver_b):
        init_data = (selector("initialize((address,uint256)[],bytes[])") +
                     abi_encode(["(address,uint256)[]", "bytes[]"],
                                [[(agent.address, ALL_ROLES), (trader.address, ALL_ROLES)], []]))
        data = (selector("deployProxy(address,uint256,bytes)") +
                abi_encode(["address", "uint256", "bytes"], [RESOLVER_IMPL, salt_b, init_data]))
        txs["deploy_trader_resolver"] = must_send(agent, FACTORY, data, "deployProxy trader resolver", gas_hint=1_200_000)
    set_env("ENS_TRADER_RESOLVER_ADDRESS", resolver_b)

    # ---------- 5) register subnames ----------
    expiry = int(time.time()) + YEAR
    subnames = [
        ("trader", resolver_b),
        ("treasury", resolver_a),
        ("signal", resolver_a),
    ]
    for label, res in subnames:
        owner = find_owner(user_registry, label)
        if owner and owner.lower() == agent.address.lower():
            print(f"subname {label}: already registered to agent")
            continue
        data = (selector("register(string,address,address,address,uint256,uint64)") +
                abi_encode(["string", "address", "address", "address", "uint256", "uint64"],
                           [label, agent.address, ZERO_ADDR, res, DEFAULT_OWNER_BITMAP, expiry]))
        txs[f"register_{label}"] = must_send(agent, user_registry, data, f"register {label}.arusmarkets.eth")

    # ---------- 6) records ----------
    agent_bytes = bytes.fromhex(agent.address[2:])
    # parent records on resolver A
    if resolver_text(resolver_a, "arusmarkets.eth", "description") is None:
        data = (selector("setAddress(bytes,uint256,bytes)") +
                abi_encode(["bytes", "uint256", "bytes"], [dns_encode("arusmarkets.eth"), 60, agent_bytes]))
        txs["parent_set_addr"] = must_send(agent, resolver_a, data, "parent setAddress(60)")
        parent_texts = [
            ("description", "ARUS — autonomous market agent: trades SaucerSwap V2 (Hedera testnet) + Uniswap v3 (Base Sepolia) under deterministic guardrails; every decision is written to an HCS audit topic."),
            ("mcp", "hcs://0.0.11711462 (decision feed via Hedera mirror node)"),
            ("a2a", "hcs://0.0.11711462"),
            ("hedera.account", HEDERA_ACCOUNT),
            ("hcs.topic", HCS_TOPIC),
            ("payment.preferred", "USDC on Hedera testnet (token 0.0.5449); Base Sepolia for Uniswap leg"),
            ("url", "https://hashscan.io/testnet/topic/0.0.11711462"),
        ]
        for k, v in parent_texts:
            txs[f"parent_text_{k}"] = set_text(agent, resolver_a, "arusmarkets.eth", k, v)
    else:
        print("parent records already set")

    # trader records: agent sets the static ones…
    if resolver_text(resolver_b, "trader.arusmarkets.eth", "description") is None:
        txs["trader_text_description"] = set_text(
            agent, resolver_b, "trader.arusmarkets.eth", "description",
            "ARUS trading desk — executes guardrail-approved trades on SaucerSwap V2. Record editing is delegated via ENSv2 EAC to the trader ops key.")
        txs["trader_text_hedera"] = set_text(
            agent, resolver_b, "trader.arusmarkets.eth", "hedera.account", HEDERA_ACCOUNT)
    # …and the TRADER KEY writes its own status record (EAC delegation proof)
    cur_status = resolver_text(resolver_b, "trader.arusmarkets.eth", "status")
    if not cur_status or "delegated" not in cur_status:
        txs["trader_self_set_status"] = set_text(
            trader, resolver_b, "trader.arusmarkets.eth", "status",
            "active — records edited by the delegated trader key (ENSv2 EAC), parent name untouched")

    # treasury + signal records on resolver A
    if resolver_text(resolver_a, "treasury.arusmarkets.eth", "description") is None:
        txs["treasury_text_description"] = set_text(
            agent, resolver_a, "treasury.arusmarkets.eth", "description",
            "ARUS treasury — Hedera testnet account holding the trading float; balances are public via the mirror node.")
        txs["treasury_text_hedera"] = set_text(
            agent, resolver_a, "treasury.arusmarkets.eth", "hedera.account", HEDERA_ACCOUNT)
    if resolver_text(resolver_a, "signal.arusmarkets.eth", "description") is None:
        txs["signal_text_description"] = set_text(
            agent, resolver_a, "signal.arusmarkets.eth", "description",
            "ARUS signal service — every trade signal and decision is published to the HCS topic (the public, tamper-evident signal feed).")
        txs["signal_text_feed"] = set_text(
            agent, resolver_a, "signal.arusmarkets.eth", "signal.feed", f"hcs://{HCS_TOPIC}")

    # ---------- 7) verify ----------
    print("\n--- verification ---")
    for label, _ in subnames:
        print(f"findOwner({label}.arusmarkets.eth):", find_owner(user_registry, label))
    print("parent description:", (resolver_text(resolver_a, "arusmarkets.eth", "description") or "")[:60], "…")
    print("trader status (written by trader key):", resolver_text(resolver_b, "trader.arusmarkets.eth", "status"))
    print("signal feed:", resolver_text(resolver_a, "signal.arusmarkets.eth", "signal.feed"))
    print("agent Sepolia balance after:", int(rpc("eth_getBalance", [agent.address, "latest"]), 16) / 1e18)
    print("\nTXS:", json.dumps(txs, indent=1))


if __name__ == "__main__":
    main()
