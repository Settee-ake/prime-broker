# Venue integrations

The Prime engine quotes and routes across eight Solana perp venues. Research and
endpoint checks are as of December 2026.

| Venue | Liquidity model | Market data (keyless) | Order placement | Status in engine |
| --- | --- | --- | --- | --- |
| Phoenix | CLOB | `perp-api.phoenix.trade` | On-chain CPI | Live book; attested preview fills |
| Pacifica | CLOB | `api.pacifica.fi` | Agent-key signed REST | Live book; live fills with agent key |
| Backpack | CLOB | `api.backpack.exchange` | ED25519 API key | Live book; live fills with API key |
| Imperial | CLOB | `api.imperial.trade` | Armada omnibus | Live book; attested preview fills |
| **Bullet** | CLOB (Solana network extension) | `tradingapi.bullet.xyz/fapi/v1/*` (Binance FAPI compatible) | Delegate ed25519 key signs txs via Bullet SDK | Live book + hourly funding in the funding scanner; attested preview fills |
| **Velocity** | DLOB + vAMM (Drift fork) | `dlob.velocity.exchange/l2`, `data.velocity.exchange` | `@velocity-exchange/sdk` (on-chain, sub-accounts, delegates) | Live book; attested preview fills |
| **Jupiter Perps** | Oracle pool (JLP), keeper-filled | `perps-api.jup.ag/v1/market-stats`, `/v1/pool-info` (undocumented, used by jup.ag) | On-chain PositionRequest, filled by Jupiter keepers in ~45s | Modelled oracle ladder; attested preview fills |
| **GMTrade** | Oracle pool (GMX-Solana), keeper-filled | `gmtrade-web-backend.gmtrade.xyz/cache/prices/tickers` (undocumented, used by gmtrade.xyz) | `gmsol-sdk` (Rust/WASM) | Modelled oracle ladder; attested preview fills |

## Notes per venue

**Bullet.** Documented REST/WS API at https://tradingapi.bullet.xyz/docs/. Limits: 50 req/s per IP
(150 burst). Market symbols are `SOL-USD`, `BTC-USD`, ... The exchange currently reports
0 bps maker/taker fees (override with `BULLET_TAKER_FEE_BPS`). Funding settles hourly.

**Velocity.** Drift fork. The program isn't open source yet (pending audit); the TS SDK is
`@velocity-exchange/sdk`. L2 prices are 1e6-scaled and sizes 1e9-scaled. Five perp markets
(SOL, BTC, ETH, HYPE, ZEC) and thin volume, so it rarely wins a route today.

**Jupiter Perps.** No resting book. Fills at the oracle price, plus a 6 bps open fee and a
price-impact fee of up to `maxPriceImpactFeePercent`. The engine models this as notional
buckets at the oracle price. Each bucket's effective price includes the fee and a linear impact
estimate, and depth is capped by the pool's available long or short liquidity. Lists SOL, ETH
and BTC only. Jupiter's official Perps API is still marked work-in-progress.

**GMTrade.** The GMX V2 deployment on Solana (program `Gmso1uvJnLbawvw7yezdfCDcPydwW2s2iqG3w6MDucLo`).
Tickers give min/max oracle prices as fixed-point integers. The engine learns each token's
scale once from the public candles endpoint. Depth and impact are modelled
(`GMTRADE_MODEL_LIQUIDITY_USD`, `GMTRADE_MODEL_MAX_IMPACT_BPS`) because they're pool-specific
and only readable on chain.

Which supported markets each new venue lists is in `packages/engine/src/feeds/listings.ts`.

## What is needed to go live on the new venues

Market data needs nothing. Real fills on each venue need the following from the account owner:

- **Bullet:** sign in at https://app.bullet.xyz with a Solana wallet, deposit USDC, then generate
  an ed25519 delegate keypair locally and register it as a delegate in the Bullet web app. A
  delegate can trade but can't withdraw, and it can be revoked at any time. The engine will need
  the main account address and the delegate secret key as server env vars on the host (never in chat
  or in the repo).
- **Velocity:** a Solana keypair funded with SOL for fees and USDT/USDC collateral, set up as a
  Velocity sub-account delegate.
- **Jupiter Perps / GMTrade:** a funded Solana keypair. Orders are on-chain requests that the
  venue's keepers execute, so there's no API key.
