# Solana Prime Broker — Hackathon Master Plan, Progress & Handoff

> Kept up-to-date on `main` (`Settee-ake/prime-broker`) so you can seamlessly pitch, judge-demo, or resume development on any AI platform.

---

## 1. Killer Features (Why Traders & Judges Pick Prime Over Standalone Perps or Aggregators)

1. **92.5% Cross-Venue Margin Savings (Net-Delta Margin):** Long $100k SOL on Phoenix + Short $100k SOL on Pacifica requires **$20,000** isolated margin across two DEXs, but only **$1,500** in Prime (1.5% cross-venue basis buffer vs 20% isolated). Enforced deterministically in both Rust (`programs/prime-vault/src/margin.rs`) and TypeScript (`packages/engine/src/margin.ts`).
2. **Multi-Collateral Prime Credit & Financing (JitoSOL + USDC + SOL + BTC + ETH):** Post yield-bearing **JitoSOL (+7.85% staking APY, 85% LTV)** or spot SOL/BTC/ETH once in a single Prime Vault to margin perps across all 4 venues *and* borrow USDC from a dynamic-APR Prime Credit Line without selling spot.
3. **4-Venue Fee-Adjusted Smart Order Router (SOR):** Aggregates live orderbooks across **Phoenix Perps, Pacifica, Backpack, and Imperial Armada** across **24 perp markets**, splitting orders by *after-fee* effective execution price to beat any single venue.
4. **1-Click Delta-Neutral Funding Yield Arb:** Live funding-rate scanner across Phoenix, Pacifica, and Backpack (all 24 markets, surfacing 28%–106%+ APR spreads like `JUP`, `VIRTUAL`, `WLD`, `CRV`) with 1-click hedged deployment.
5. **Institutional Leg-Risk Protection & Omnibus Risk Engine:** Pre-trade slippage circuit breaker, automatic reverse-IOC unwinding if a sibling venue leg rejects (`0` residual delta), 4-venue Omnibus collateral utilization monitor & rebalancer, continuous automated Liquidation Keeper, and on-chain/engine Insurance Fund.
6. **Consumer-Grade UX + Privy.io Onboarding:** Backpack-grade dark/light terminal, Email/Google/Solana embedded wallet onboarding via Privy.io, 24-token searchable market picker, Liquidation Stress Lab (-50% to +50%), and 1-click **▶ Prime Demo** walkthrough.

---

## 2. Wishlist to Build Next (To Win the Hackathon)

1. **Live On-Chain Mainnet Proof (Solscan Receipts):** Fund deployer `Dt9pNKqzETdtiBXsefuKZRSPtL2MBoSjXEgaCffsVgcG` (~1.1 SOL) and deploy `prime_vault.so` to Solana Mainnet so judges can click live Solscan tx links for `init_vault`, `deposit`, `withdraw`, `attest_venue_fill`, and `liquidate`.
2. **Real Browser Wallet Signing (`useSignAndSendTransaction`):** Wire Privy's Solana signer in `apps/web` to sign and broadcast the real unsigned Mainnet SPL USDC transactions already built by `POST /api/vault/build-tx`.
3. **Micro-Scale Real-Money Cross-Venue Hedge:** Wire real Phoenix Mainnet CPI market/seat accounts + 1 funded off-chain omnibus account (Pacifica or Backpack with $50–$100 USDC) to execute a verifiable live Mainnet cross-venue hedge.
4. **Permanent Public HTTPS URL:** Deploy the single-port production server (`apps/web/dist` + `/api` + `/ws`) to Railway, Render, or Fly.io with a custom domain so judges never hit an expiring tunnel.
5. **Proof-of-Solvency & Merkle Attestation Page:** Publish a live verifiable Merkle root / on-chain attestation log proving `Vault USDC + Omnibus Balances >= Sum(User Net Equities)` every epoch (directly answering post-FTX custody skepticism).
6. **2-Minute Hackathon Pitch Video & Live Demo Script:** Record a crisp 2-min walkthrough: Problem (fragmented perp margin) → **▶ Prime Demo** (92.5% margin savings + JitoSOL collateral carry + Leg-Risk Auto-Unwind) → Solscan Mainnet Vault proof.
7. **Post-Hackathon Production Hardening:** Postgres + Redis persistence (replacing `.prime-state.json`), enforce `verifyPrivyAuthHeader` on all mutating endpoints, HSM/MPC key custody (Turnkey/Fireblocks), and smart contract security audit.

---

## 3. Current Verified Progress (~95% Hackathon-Ready; remaining items need funds/accounts)

| Component | Status | Verified Evidence |
| --- | --- | --- |
| **Rust Solana Program (`programs/prime-vault`)** | Built & Tested (24 markets × 4 venues) | **8/8 Rust tests pass**, `prime_vault.so` compiled via `cargo build-sbf` with zero sBPF stack warnings (`f8de1a0`). Includes SPL USDC custody checks, Phoenix CPI, `attest_venue_fill`, and `liquidate` + Insurance Fund. |
| **4-Venue Live Feeds & 24-Token Registry** | Live | Phoenix, Pacifica, Backpack, Imperial live orderbooks + 24/24 live funding opportunities (`771e006`, `7c4e202`). |
| **4-Venue SOR + 92.5% Net-Delta Margin** | Live & Tested | **4/4** router/margin unit tests pass + live `/api/quote`, `/api/execute`, `/api/hedge`, `/api/rebalance`, `/api/close`. |
| **Multi-Collateral Prime Credit & Borrow/Lend** | Live & Tested | **2/2** credit tests pass + live `/api/prime/credit`, `/api/prime/collateral`, `/api/prime/borrow`, `/api/prime/repay` (`8ebd132`, `33004ab`). |
| **Backpack ED25519 Signer & Leg-Risk Auto-Unwind** | Live & Tested | **3/3** execution tests pass + live `/api/prime/test-leg-risk` auto-unwinds to `0` residual delta (`5ea05be`). |
| **Omnibus Treasury, Liquidation Keeper & Insurance Fund** | Live | Continuous keeper sweeps, $100k omnibus utilization monitor, $25k Insurance Fund, `/api/prime/treasury`, `/api/prime/risk` (`63d4888`). |
| **Privy.io Auth + Helius Mainnet RPC + Vault Tx Builder** | Live | Privy Email/Google/Solana modal verified; Helius Mainnet RPC live (`mainnet-beta`); `/api/vault/build-tx` builds real unsigned Mainnet SPL USDC transactions; `/api/auth/session` verifies Privy JWKS. |
| **Write-Route Auth (Privy JWT)** | Live & Tested | Official `@privy-io/node` access-token verification; `requireWriteAuth` binds `owner` to the caller's Privy-linked Solana wallets (identity token or `PRIVY_APP_SECRET`), fails closed in `enforce`, and records the Privy user → wallet → engine account mapping. `GET /api/me` onboarding handshake. See docs/PRIVY.md. |
| **Wallet-Signed Vault Deposits/Withdrawals** | Built & Tested (awaiting mainnet program) | Fixed account order in `/api/vault/build-tx` to match `deposit_withdraw.rs`; browser signs via Privy embedded wallet or any Wallet Standard wallet; `POST /api/vault/submit-tx` broadcasts, confirms and credits the ledger once per signature. **2/2** tx-layout tests. |
| **Proof-of-Solvency** | Live & Tested | Per-epoch Merkle root of user net equities vs vault USDC (on-chain ATA) + omnibus + insurance fund; `/api/solvency`, `/api/solvency/proof`; **Proof of Solvency** tab verifies your inclusion proof in-browser; optional SPL Memo root posting. **4/4** tests. |
| **Persistence** | Live & Tested | `DATABASE_URL` (Postgres JSONB) or `REDIS_URL` (hash) or file; debounced write-behind; verified against real Postgres 16 + Redis. **3/3** tests. |
| **Hosting** | Config ready | `Dockerfile`, `render.yaml`, `fly.toml`, `DEPLOY.md`; `SOLANA_KEEPER_SECRET_KEY` env for hosted keepers. |
| **Consumer UI (Backpack Design System)** | Live & Built | Prime Portfolio Hero Bar, Prime Credit tab, Treasury & Risk tab, Funding Yield, Stress Lab, 24-token picker, **▶ Prime Demo** (`pnpm -r build` passes). |

---

## 4. What's Not Done (Unfinished Todo List)

- [ ] **Mainnet launch**: follow [`docs/MAINNET_LAUNCH.md`](docs/MAINNET_LAUNCH.md) (multisig admin + guardian + keeper keys, ~1.5 SOL deployer, GitHub `mainnet` environment, then the "Deploy prime-vault to mainnet" workflow). Vault governance (timelock, pause, attestation cap), custody caps and live-mode guards are already built.
- [ ] **Deploy to permanent public HTTPS hosting** — config is done (`Dockerfile`, `render.yaml`, `fly.toml`, see `DEPLOY.md`); needs a Render/Fly account to click deploy.
- [x] **Connect browser wallet signing** in `apps/web` (Privy `useSignTransaction` / Wallet Standard) → `POST /api/vault/submit-tx`. Goes live as soon as the program is on Mainnet.
- [ ] **Wire real Phoenix Mainnet CPI market/seat accounts** and fund omnibus USDC on **Pacifica** (`7irhaAGVm21JryxAgfdPfqkWisg8QJJrsh4qZSU2JpXY`) and/or **Backpack** (`BACKPACK_API_KEY` + `BACKPACK_API_SECRET`) to switch fills from `attested_preview` to real matched exchange orders.
- [x] **Enforce Privy JWT middleware** on all write API routes (`PRIME_AUTH_MODE=enforce`).
- [x] **Migrate `.prime-state.json` to Postgres/Redis** (`DATABASE_URL` / `REDIS_URL`). Note: still a single-writer engine; run one instance until per-request locking is added.
- [x] **Proof-of-Solvency & Merkle attestation page** (wishlist #5).
- [ ] **Record 2-minute hackathon demo video & finalize pitch deck** — script and slide outline ready in `docs/DEMO_SCRIPT.md`.

---

## Quick Resume Commands

```bash
# Install & build both engine and web production bundle
pnpm install && pnpm -r build

# Run all 23 Engine unit tests
pnpm test:engine

# Run all 8 Rust tests & compile Solana SBF binary
cargo test --manifest-path programs/prime-vault/Cargo.toml
cargo build-sbf --manifest-path programs/prime-vault/Cargo.toml

# Start single-port production server (web + /api + /ws on http://localhost:8787)
pnpm --filter @prime-broker/engine dev
```
