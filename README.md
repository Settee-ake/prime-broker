# Pennysia Prime

**The prime broker for Solana perps.** Deposit USDC once, trade on 8 Solana perp venues at the best price, and margin all your positions together. Pennysia Prime is a product of [Pennysia](https://pennysia.com).

- **Live app:** https://solana-prime-broker.onrender.com
- **On-chain vault (devnet):** [`BW3FkViJM2rifBsvqREhL9XwHBti2fqaR6BxcLKtJUWQ`](https://explorer.solana.com/address/BW3FkViJM2rifBsvqREhL9XwHBti2fqaR6BxcLKtJUWQ?cluster=devnet)
- **Built for:** Solana Perps & Prediction Markets hackathon (main track), December 2026

## The problem

Perp liquidity on Solana is split across many venues. A trader who wants the best price has to fund each venue separately, watch several order books, and post full margin on every venue, even when a long on one venue and a short on another cancel out. A hedge that is flat overall can still be liquidated one leg at a time.

## What Pennysia Prime does

| | |
| --- | --- |
| **One vault** | USDC goes into one on-chain vault program (`prime-vault`), one margin account per wallet. |
| **Best price across 8 venues** | A fee-aware smart order router splits each order across Phoenix, Pacifica, Backpack, Imperial, Bullet, Velocity, Jupiter Perps and GMTrade. Every order shows what it **saved in bps against the best single venue**. |
| **Cross-venue margin** | Margin is net-delta across venues: a hedged long/short pair needs a 1.5% basis buffer instead of full margin on both legs. |
| **Leg-risk protection** | If one leg of a multi-venue order fails, the filled legs are unwound automatically. |
| **Custody map and caps** | The Risk tab shows where funds sit, who controls them, and exposure against a cap per venue. |
| **Governed vault** | Multisig admin, timelocked config changes, guardian pause, a cap on what a keeper can attest per fill. |
| **Proof of solvency** | Merkle proof of liabilities against vault balances. |
| **Easy sign-up** | Privy email/Google login with an embedded Solana wallet, or Phantom, Solflare, Backpack and Jupiter wallets. |

## Try it

1. Open https://solana-prime-broker.onrender.com (the free host may take ~30 s to wake up).
2. Pick a market with the token search (24 markets) and watch the consolidated book and chart, live from the venues.
3. Enter a size and see the route split, fees and **saved vs best single venue**, then place the order (paper fills at live prices).
4. Click **Prime Demo** to run a multi-venue order, a delta-neutral hedge and a leg-failure unwind in one go.
5. Open **Risk** for the stress test and custody map, and **Vault** for the on-chain program, PDAs, governance and proof of reserves.

## Why Solana

Venues settle on Solana, so one vault program can hold collateral and record fills from every venue in the same place, cheaply and in real time. The vault's margin account per wallet is a PDA anyone can audit, and low fees make a per-fill on-chain attestation practical.

## Architecture

```mermaid
flowchart LR
  U[Trader: Privy or Solana wallet] -->|deposit / withdraw USDC, signed in browser| V[(prime-vault program<br/>Pinocchio, on Solana)]
  U -->|orders| E[Engine<br/>router, margin, risk]
  E -->|live books, funding, candles| X[8 perp venues<br/>Phoenix, Pacifica, Backpack, Imperial,<br/>Bullet, Velocity, Jupiter, GMTrade]
  E -->|live mode: venue orders| X
  E -->|keeper: attest fills per user| V
  G[Squads multisig admin<br/>guardian pause] -->|timelocked config| V
  W[Web terminal<br/>React + Vite] --- E
```

- **`programs/prime-vault`** (Rust, Pinocchio): vault config and per-user margin PDAs, USDC deposit/withdraw by SPL transfer, keeper-attested venue fills with replay protection and a per-fill cap, net-delta margin and liquidation, propose/apply/cancel config with timelock, guardian pause. 15 unit tests.
- **`packages/engine`** (TypeScript): venue feeds, consolidated order book, fee-aware router and savings receipt, cross-venue margin and risk, custody caps, execution (paper, or live on Pacifica and Backpack), on-chain attestation, Privy auth, Postgres/Redis storage, proof of solvency, vault admin CLI. 58 tests.
- **`apps/web`** (React): trading terminal with Trade, Credit, Earn, Risk and Vault views.

## What is live and what is simulated

| Live today | Simulated in the demo |
| --- | --- |
| Prices, order books, funding and candles from all 8 venues | Order fills (paper mode, at live venue prices). Live orders need venue API keys and `PRIME_EXECUTION_MODE=live`. |
| Router, route split and savings vs best single venue | Account balances start with a $10,000 paper balance. In live mode accounts start at $0 and only on-chain deposits count. |
| `prime-vault` program deployed and initialized on devnet | Prime Credit APYs and lending pool size are model values (no lending pool yet). |
| Privy sign-up and wallet-signed vault deposit/withdraw transactions | Stress test and "Simulate leg fault" are what-if tools by design. |

Going live on mainnet is a checklist, not a rewrite: see [docs/MAINNET_LAUNCH.md](docs/MAINNET_LAUNCH.md).

## Devnet deployment

| | |
| --- | --- |
| Program (`prime-vault`) | [`BW3FkViJM2rifBsvqREhL9XwHBti2fqaR6BxcLKtJUWQ`](https://explorer.solana.com/address/BW3FkViJM2rifBsvqREhL9XwHBti2fqaR6BxcLKtJUWQ?cluster=devnet) |
| Deploy transaction | [`3wSEFAfs…iEGA6RiQY`](https://explorer.solana.com/tx/3wSEFAfs5LhECuLYK7u73odMwuLV9e7WweeNemezHHinG74RvvWn53xiEGu47F4WjsXCqhg2vovjQv9iEGA6RiQY?cluster=devnet) |
| Vault initialized | [`Z6Jc65o4…g4YHhkK`](https://explorer.solana.com/tx/Z6Jc65o4G1HWSTY8398V5RGYbGox96zxZ4F2rw6S4KmDDo1YV8Jf8KzQsHaJTdwVgyy3uGkDhqxVG1apg4YHhkK?cluster=devnet) |
| Upgrade authority / admin | `Hjcw2fV46LvcFbQdVKEWKMwUWENSNdyENmYavxtJD9Rk` |
| Keeper | `2VPZgdhC52Ygvn2EkZazsASvZwpzo1p2fjhwjjDGtRXo` |
| Collateral mint (devnet USDC) | `4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU` |

Built and deployed from CI by [`.github/workflows/deploy-devnet.yml`](.github/workflows/deploy-devnet.yml) (devnet build: 60 s timelock, devnet USDC).

## Run it locally

```bash
pnpm install
pnpm dev:engine   # http://localhost:8787
pnpm dev:web      # http://localhost:5173
```

Point the engine at the devnet vault with `SOLANA_RPC_URL=https://api.devnet.solana.com`, `PRIME_VAULT_PROGRAM_ID=BW3FkViJM2rifBsvqREhL9XwHBti2fqaR6BxcLKtJUWQ` and `PRIME_USDC_MINT=4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU`. Hosting: [DEPLOY.md](DEPLOY.md). Privy setup: [docs/PRIVY.md](docs/PRIVY.md). Venue research: [docs/VENUES.md](docs/VENUES.md).

## Tests

```bash
pnpm test:program   # 15 Rust tests (margin, liquidation, governance, SPL transfer encoding)
pnpm test:engine    # 58 TypeScript tests (router, margin, custody, credit, execution, auth, vault tx, solvency)
pnpm build          # TypeScript + Vite production build
```

CI runs all of these plus a reproducible `cargo build-sbf` on every push.

## Credits

Market data and execution from [Phoenix](https://phoenix.trade), [Pacifica](https://pacifica.fi), [Backpack](https://backpack.exchange), Imperial, Bullet, Velocity, [Jupiter Perps](https://jup.ag/perps) and GMTrade. Sign-up and wallets by [Privy](https://privy.io). Solana RPC by [Helius](https://helius.dev). Multisig admin designed for [Squads](https://squads.so).
