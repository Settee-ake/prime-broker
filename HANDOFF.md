# Solana Prime Broker — Handoff & Unfinished Work Tracker

This file is kept up-to-date on `main` so you can seamlessly resume development on any AI platform or local machine.

## Current Verified Architecture (All Live & Tested)

- **On-Chain Solana Program (`programs/prime-vault`):**
  - Program ID: `4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h`
  - Pinocchio Rust program synced to **24 markets × 4 venues** (`Phoenix`, `Pacifica`, `Backpack`, `Imperial`) using heap-allocated `Vec<MarketExposure>` (zero sBPF stack warnings).
  - Hardened SPL USDC custody validation (`EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v` + `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` + ATA owner checks).
  - Instructions: `init_vault`, `deposit`, `withdraw`, `execute_phoenix_order` (CPI), `attest_pacifica_fill`, `attest_venue_fill`, `liquidate` (50/50 Insurance Fund + liquidator bounty).
  - Tests: **8/8 Rust unit tests pass** + `cargo build-sbf` builds `prime_vault.so` cleanly.
- **Prime Broker Engine (`packages/engine`):**
  - **4 live perp venue feeds:** Phoenix (`perp-api.phoenix.trade`), Pacifica (`api.pacifica.fi`), Backpack (`api.backpack.exchange`), Imperial (`api.imperial.trade`).
  - **24-token perp registry** (`src/tokens.ts`) + live Funding Yield Scanner across Phoenix/Pacifica/Backpack (`src/feeds/funding.ts`).
  - **4-venue fee-adjusted Smart Order Router** (`src/router.ts`) & **92.5% cross-venue net-delta margin netting** (`src/margin.ts`).
  - **Multi-Collateral Prime Credit & Borrow/Lend Financing** (`src/credit.ts`): USDC (100% LTV), JitoSOL (85% LTV, +7.85% staking APY), SOL (80% LTV), BTC (85% LTV), ETH (85% LTV), plus kinked-curve USDC credit line (`/api/prime/credit`, `/api/prime/collateral`, `/api/prime/borrow`, `/api/prime/repay`).
  - **Institutional Execution & Leg-Risk Protection** (`src/execution.ts`): Backpack ED25519 request signing, slippage circuit breaker, and automatic reverse-IOC unwind on partial leg failure (`0` residual delta).
  - **Omnibus Treasury, Automated Liquidation Keeper & Insurance Fund** (`src/risk.ts`): 4-venue omnibus utilization monitoring, rebalancing (`/api/prime/treasury`, `/api/prime/rebalance-treasury`), continuous keeper sweeps + $25k Insurance Fund (`/api/prime/risk`, `/api/prime/liquidate`).
  - **Privy JWT Verification** (`src/auth.ts`) & **Real Mainnet SPL USDC Vault Tx Builder** (`src/vaultTx.ts` → `POST /api/vault/build-tx`).
  - **Single-port production server:** `server.ts` serves `apps/web/dist` directly on port `8787` alongside `/api/*` and `/ws`.
  - Tests: **9/9 engine unit tests pass** (`router.test.ts`, `execution.test.ts`, `credit.test.ts`).
- **Consumer Frontend (`apps/web`):**
  - Backpack-inspired dark/light terminal with **Prime Portfolio Hero Bar**, **Prime Credit & Collateral** tab, **Treasury & Risk** tab, **Funding Yield** scanner, **Liquidation Stress Lab**, **24-token searchable market selector**, **4-venue routing toggles**, **Privy.io** consumer login, and **▶ Prime Demo** 1-click walkthrough.

---

## Remaining Unfinished Items (To Go 100% Live Mainnet & Win Hackathon)

### 1. Solana Mainnet Deployment (Required for Hackathon Acceptance)
- **Status:** `prime_vault.so` is compiled and ready, Helius Mainnet RPC is wired in `.env`, but deployer wallet `Dt9pNKqzETdtiBXsefuKZRSPtL2MBoSjXEgaCffsVgcG` has `0.000000 SOL`.
- **Action needed:**
  1. Send **~1.1 SOL** to `Dt9pNKqzETdtiBXsefuKZRSPtL2MBoSjXEgaCffsVgcG` on Solana Mainnet (most of it is recoverable rent after the hackathon via `solana program close`).
  2. Run `./scripts/deploy-mainnet.sh`.
  3. Verify `prime_vault` live on Solscan (`4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h`) and run one live `init_vault` + `deposit` tx.

### 2. Permanent Public HTTPS Hosting (For Hackathon Judges)
- **Status:** Currently runs as a single-port production server (`pnpm --filter @prime-broker/engine dev` on port `8787`, serving `apps/web/dist` + `/api` + `/ws`). No permanent cloud host deployed yet.
- **Action needed:**
  - Deploy repo `Settee-ake/prime-broker` to **Railway**, **Render**, or **Fly.io**:
    - Build command: `pnpm install && pnpm -r build`
    - Start command: `pnpm --filter @prime-broker/engine start` (or `tsx packages/engine/src/server.ts`)
    - Env vars: `HELIUS_API_KEY`, `VITE_PRIVY_APP_ID`, `PRIVY_APP_ID`, `PRIVY_APP_SECRET`, `PRIME_VAULT_PROGRAM_ID=4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h`, `PORT=8787`.

### 3. Real-Money Live Venue Execution (Optional for Demo, Required for Production)
- **Phoenix Mainnet CPI:** Wire live Phoenix Mainnet market/seat accounts into `execute_phoenix_order` once `prime_vault.so` is deployed on Mainnet.
- **Pacifica Mainnet Live Fills:** Ed25519 agent key signing is already wired and verified; deposit USDC into `PACIFICA_ACCOUNT` (`7irhaAGVm21JryxAgfdPfqkWisg8QJJrsh4qZSU2JpXY`) at `app.pacifica.fi` to switch from `attested_preview` to `live_mainnet`.
- **Backpack Mainnet Live Fills:** Ed25519 signing is built and tested (`src/execution.ts`); add `BACKPACK_API_KEY` + `BACKPACK_API_SECRET` to `.env` to activate live IOC order routing.
- **Imperial Armada:** Live orderbook is integrated; add authenticated execution once Imperial publishes trading API keys.

### 4. Browser Wallet Signing Integration
- `POST /api/vault/build-tx` already returns a real unsigned Mainnet Solana `Transaction` (base64) with Helius blockhash and SPL USDC ATAs.
- Next step: wire Privy's `useSignAndSendTransaction` in `apps/web` to sign and broadcast that base64 transaction once `prime_vault.so` is deployed on Mainnet.

### 5. Production Hardening (Post-Hackathon)
- Replace `.prime-state.json` (`accountStore.ts`) with PostgreSQL + Redis.
- Enforce `verifyPrivyAuthHeader` middleware on write endpoints (`/api/execute`, `/api/hedge`, `/api/prime/borrow`, `/api/prime/collateral`).
- Move keeper/agent keys to HSM/MPC (Turnkey/Fireblocks) and complete a smart-contract audit.

---

## Quick Commands to Resume Anywhere

```bash
# 1. Install & build everything
pnpm install
pnpm -r build

# 2. Run all Engine unit tests (9 tests)
pnpm --filter @prime-broker/engine exec tsx --test src/router.test.ts src/execution.test.ts src/credit.test.ts

# 3. Run all Rust tests (8 tests) & build Solana SBF binary
cargo test --manifest-path programs/prime-vault/Cargo.toml
cargo build-sbf --manifest-path programs/prime-vault/Cargo.toml

# 4. Run single-port production server (serves web + /api + /ws on http://localhost:8787)
pnpm --filter @prime-broker/engine dev
```
