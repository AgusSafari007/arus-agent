# Uniswap Developer Feedback — from building ARUS (ETHGlobal Agentic Markets)

We integrated Uniswap v3 on **Base Sepolia** as the second execution leg of an
autonomous trading agent: we created and seeded our own pool
(MockUSDC/SAFAR, fee tier 3000) through the NonfungiblePositionManager,
quoted with QuoterV2, and executed swaps through SwapRouter02 from the
agent's executor path. Everything was done with raw contract calls from our
own scripts (Python + eth_abi, no SDK) — a good stress test of the docs and
deployment story.

## What worked well

- **Canonical deployments exist and behave exactly as documented.**
  Factory `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24`, NPM
  `0x27F971cb582BF9E50F397e4d29a5C7A34f11faA2`, SwapRouter02
  `0x94cC0AaC535CCDB3C01d6787D6413C739ae12bc4`, QuoterV2
  `0xC5290058841028F1614F3A6F0F5816cAd0df5E27` on Base Sepolia all answered
  correctly (`feeAmountTickSpacing(3000) = 60` sanity check passed).
- **`createAndInitializePoolIfNecessary` + `mint` in the NPM** made seeding
  a brand-new pool a two-transaction flow. For an agent that has to bootstrap
  its own market, this is exactly the right shape.
- **QuoterV2 returning real values over `eth_call`** (instead of the old
  revert-encoded Quoter) made agent-side price checks trivial.

## Friction we hit

1. **Finding the Base Sepolia addresses took cross-referencing three
   sources** (the official Base deployments page foregrounds mainnet; the
   Sepolia table lives elsewhere) and we still verified every address
   on-chain before trusting it. A single canonical, machine-readable
   deployments JSON (per chain, per contract) linked from the docs
   landing page would remove this entirely — agents consume JSON, not
   markdown tables.
2. **SwapRouter vs SwapRouter02 struct drift is a recurring footgun.**
   `exactInputSingle` differs by one field (deadline). We hit the same class
   of issue on a V3 fork elsewhere in this build. A one-page "which router
   is deployed where, with which struct" cheat sheet (and the function
   selectors) would save every integrator an hour.
3. **No guided "first pool on testnet" path.** Seeding a pool requires
   knowing tick spacing, full-range tick bounds divisible by the spacing,
   and sqrtPriceX96 math. A short quickstart (or a helper contract) aimed
   at "create your first pool from a script" would lower the barrier a lot,
   especially for agent builders who never open the web app.
4. **`eth_estimateGas` under-estimates NPM mint** on L2 in our environment;
   we standardized on estimate × 1.15. Worth a note in the periphery docs.

## What we wished existed

- **An official MCP server (or agent toolkit) for Uniswap** — pool lookup,
  quoting, and swap building as agent tools. We ended up publishing our
  agent's endpoints as ENS text records and hand-rolling the calls; a
  first-party agent interface would standardize this for the whole
  Agentic Markets track.
- **A true `view` quoter.** QuoterV2 works over eth_call, but its
  non-view signature still confuses tooling that refuses to call
  non-view functions off-chain.

## Overall

The v3 contracts on Base Sepolia were the most "boring" part of our build —
in the best sense: once the addresses were verified, every call did exactly
what the docs said. The gaps are all in *discoverability for machines*:
canonical JSON deployments, router-variant cheat sheets, and agent-facing
interfaces.
