# Pennysia Prime: Solana perps prime broker

A consumer-ready **Hybrid Prime Broker** on Solana unifying live perpetual orderbook liquidity across **Phoenix Perps (Solana L1 Pinocchio CPI)** and **Pacifica (Ed25519 Agent-Key Omnibus)** under a single unified USDC margin vault.

## Live on Solana devnet

| | |
| --- | --- |
| Program (`prime-vault`) | [`BW3FkViJM2rifBsvqREhL9XwHBti2fqaR6BxcLKtJUWQ`](https://explorer.solana.com/address/BW3FkViJM2rifBsvqREhL9XwHBti2fqaR6BxcLKtJUWQ?cluster=devnet) |
| Deploy transaction | [`3wSEFAfs…iEGA6RiQY`](https://explorer.solana.com/tx/3wSEFAfs5LhECuLYK7u73odMwuLV9e7WweeNemezHHinG74RvvWn53xiEGu47F4WjsXCqhg2vovjQv9iEGA6RiQY?cluster=devnet) |
| Vault initialized | [`Z6Jc65o4…g4YHhkK`](https://explorer.solana.com/tx/Z6Jc65o4G1HWSTY8398V5RGYbGox96zxZ4F2rw6S4KmDDo1YV8Jf8KzQsHaJTdwVgyy3uGkDhqxVG1apg4YHhkK?cluster=devnet) |
| Upgrade authority / admin | `Hjcw2fV46LvcFbQdVKEWKMwUWENSNdyENmYavxtJD9Rk` |
| Keeper | `2VPZgdhC52Ygvn2EkZazsASvZwpzo1p2fjhwjjDGtRXo` |
| Collateral mint (devnet USDC) | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Built and deployed from CI by [`.github/workflows/deploy-devnet.yml`](.github/workflows/deploy-devnet.yml) (devnet build: 60s timelock, devnet USDC). Mainnet launch steps: [docs/MAINNET_LAUNCH.md](docs/MAINNET_LAUNCH.md).

## Why Solana Prime Broker Wins

| Problem Today | Solana Prime Broker Solution |
| --- | --- |
| Fragmented perp liquidity across Solana CLOBs | **Unified L2 Orderbook + Fee-Aware Smart Order Router (SOR)** across Phoenix Perps (3.5 bps) and Pacifica (4.0 bps) over 8 live markets (`SOL`, `BTC`, `ETH`, `HYPE`, `SUI`, `AAVE`, `DOGE`, `XRP`) |
| Isolated venue margin traps 20% collateral on hedges | **On-Chain Net-Delta Margin Vault (`prime-vault`)** cuts delta-neutral hedge margin by **92.5%** (10% × 2 isolated vs. 1.5% cross-venue basis buffer) — boosting funding arb ROE by **13.3×** |
| Asymmetric liquidation during sharp moves | **Interactive Liquidation Stress-Test Lab** demonstrates how isolated venues liquidate the losing leg on a ±25% move while the Prime Vault stays 100% protected |
| Complex institutional onboarding | **Consumer-First UX** with **Privy.io** (email, Google, Solana embedded wallet, Phantom/Solflare), live candlestick charts, 1-click Funding Yield deployment, and verifiable Solana Explorer tx links |

## Architecture (Option B1: Hybrid Prime Vault)

- **`programs/prime-vault` (Solana Pinocchio Program — 133 KB SBFv3 binary)**
  - `init_vault` — creates global `PrimeVaultConfig` PDA (`[b"prime_vault"]`) and derives the Phoenix PDA trader authority (`[b"phoenix_authority"]`).
  - `deposit` / `withdraw` — creates user `UserMarginAccount` PDA (`[b"margin", owner]`) via System Program CPI, supports real **Mainnet SPL Token USDC (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`)** CPI transfers, and enforces cross-venue net-delta margin on withdrawal.
  - `execute_phoenix_order` — executes direct `phoenix-rise` v0.17.0 CPI (`PlaceMarketOrder::invoke_signed`) signed by the vault PDA and reads live on-chain margin via `hawkeye::ViewMargin`.
  - `attest_pacifica_fill` — keeper-signed attestation with monotonic nonce replay protection for Pacifica omnibus fills.
- **`packages/engine` (Unified Liquidity, Funding Arb, & On-Chain Solana Client)**
  - Streams live Phoenix + Pacifica L2 books, live 1m/5m/15m/1h klines, and live cross-venue funding rates (`GET /api/funding`).
  - Submits real confirmed Solana transactions to `prime_vault.so` via `@solana/web3.js` and decodes live on-chain PDA state (`GET /api/chain`).
  - Includes Pacifica Ed25519 Agent-Key signing (`POST /orders/create_market`) and Phoenix PDA onboarding request builders.
- **`apps/web` (Consumer Prime Broker Terminal)**
  - **Privy.io** auth (`@privy-io/react-auth` with Solana embedded wallets + Phantom/Solflare + instant guest mode).
  - Live consolidated L2 book, interactive price chart, **Trade (SOR)**, **Earn Yield (Funding Arb Scanner)**, **Delta Hedge**, **Stress Test (Liquidation Lab)**, 1-click **Close**, and real Solana Explorer tx receipts.

## Quick Start (Local Validator + Live Mainnet Venue Feeds)

```bash
# 1. Build the Solana SBFv3 program & start local validator with prime_vault.so
cargo build-sbf --manifest-path programs/prime-vault/Cargo.toml
solana-test-validator --reset --bpf-program 4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h programs/prime-vault/target/deploy/prime_vault.so --quiet &

# 2. Install & run the engine + consumer web terminal
pnpm install
pnpm dev:engine   # http://localhost:8787
pnpm dev:web      # http://localhost:5173
```

## Mainnet Launch Kit (When Ready to Go Live)

Copy `.env.example` to `.env` and fill in your Mainnet credentials:

1. **Solana Mainnet Deploy (~1.1 SOL rent):**
   ```bash
   SOLANA_MAINNET_RPC_URL="https://mainnet.helius-rpc.com/?api-key=YOUR_KEY" \
   DEPLOYER_KEYPAIR=~/.config/solana/id.json \
   ./scripts/deploy-mainnet.sh
   ```
2. **Privy.io Consumer Accounts:** Set `VITE_PRIVY_APP_ID` in `apps/web/.env` (from [dashboard.privy.io](https://dashboard.privy.io) with Solana embedded wallets enabled).
3. **Pacifica Live Execution:** Set `PACIFICA_ACCOUNT`, `PACIFICA_AGENT_WALLET`, and `PACIFICA_AGENT_PRIVATE_KEY` in `.env` (defaults to `https://api.pacifica.fi/api/v1`).

## Deploying

See [`DEPLOY.md`](DEPLOY.md) for Render / Fly.io / Docker, and [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) for the 2-minute demo.

## Verification & Tests

```bash
pnpm test:program   # 4/4 Rust unit tests (net-delta margin, liquidation, SPL transfer encoding)
pnpm test:engine    # 23 TypeScript tests (SOR, margin, credit, execution, auth, vault tx, solvency, storage)
pnpm build          # Full monorepo TypeScript + Vite production build
```
