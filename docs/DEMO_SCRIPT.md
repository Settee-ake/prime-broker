# 2-Minute Demo Script & Pitch Outline

Target: a 2:00 screen recording of the hosted terminal, plus a 5-slide pitch that follows the same arc.
Run the hosted app with `PRIME_AUTH_MODE=demo` so the guided demo works without sign-in, or sign in first.

## Video script (≈ 2:00)

| Time | On screen | Voice-over |
| --- | --- | --- |
| 0:00–0:15 | Terminal landing, 24-market strip, 4 venue badges | "Solana perps liquidity is split across Phoenix, Pacifica, Backpack and Imperial. Each venue makes you post margin separately, so a simple hedge locks up 20% of your capital twice." |
| 0:15–0:30 | Order ticket: SOR quote for 100 SOL, route split across venues | "Prime Broker gives you one USDC vault and one order ticket. The smart order router splits every order across all four venues by after-fee price." |
| 0:30–0:55 | Click **▶ Prime Demo**: SOR fill, then Phoenix-long / Pacifica-short hedge; Hero Bar shows margin saved | "Watch a delta-neutral hedge: long on Phoenix, short on Pacifica. Isolated venues would need $20,000 margin. Prime nets the legs and needs $1,500. That's 92.5% less capital." |
| 0:55–1:10 | Treasury & Risk tab: leg-risk result shows auto-unwind to 0 residual delta | "If one leg fails, the engine unwinds the other in milliseconds, so you're never left with naked exposure." |
| 1:10–1:25 | Prime Credit tab: post JitoSOL, borrow USDC | "Collateral doesn't have to sit idle. Post JitoSOL and keep earning staking yield while it margins your perps, or borrow USDC against it." |
| 1:25–1:45 | **Proof of Solvency** tab → **Fetch & Verify Proof** → green "Proof verified" | "And because it's a prime broker, you need to trust the custody. Every epoch we publish a Merkle root of all user balances against vault and venue assets. Your browser verifies your own balance is included, with no trust in our server." |
| 1:45–2:00 | Vault Tx card → Sign & Send → Solscan link (once mainnet is live) | "Deposits and withdrawals are real Solana transactions you sign in your own wallet, on our open-source prime-vault program. One vault, four venues, provable solvency. That's Solana Prime Broker." |

Recording tips: 1440×900 browser window, dark theme, hide bookmarks bar, pre-warm the page for 30s so live books and funding rates are populated, record voice separately and lay it over.

## Pitch deck outline (5 slides)

1. **Problem.** Perp liquidity on Solana is fragmented across 4+ venues; isolated margin traps 20% collateral per leg; post-FTX, users don't trust custodial aggregators.
2. **Product.** One USDC/JitoSOL vault → cross-venue net-delta margin + 4-venue SOR + funding-arb scanner + Prime Credit.
3. **Why it's safe.** On-chain `prime-vault` program (Pinocchio, SPL USDC custody, liquidation + insurance fund), leg-risk auto-unwind, Proof-of-Solvency Merkle attestations verifiable in the browser, wallet-signed deposits.
4. **Traction / demo proof.** Live feeds from 4 venues across 24 markets, 92.5% margin savings, funding spreads of 28–106% APR surfaced live, mainnet Solscan receipts (after deploy).
5. **Roadmap & ask.** Real-money omnibus execution on Pacifica/Backpack, Phoenix CPI seats, MPC key custody, audit; ask = judges' vote / ecosystem grant.

## Before recording: checklist

- [ ] Hosted URL live (see `DEPLOY.md`)
- [ ] Program deployed to mainnet and one wallet-signed deposit confirmed (for the Solscan shot)
- [ ] `SOLVENCY_ONCHAIN_MEMO=1` on the host so the solvency tab shows an on-chain memo link
- [ ] Venue feeds green (top bar badges) before you hit record
