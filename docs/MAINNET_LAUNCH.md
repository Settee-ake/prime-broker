# Mainnet launch runbook

Everything that can be prepared without keys or money is already in the repo. This page lists
what is ready, what is still a known gap, and the exact steps only the owner can do, in order.

Paper mode stays the default. Nothing touches real funds until every live switch in step 7 is set.

## What is ready

| Area | State |
| --- | --- |
| On-chain vault (`programs/prime-vault`) | Deposits and withdrawals move real USDC (SPL transfer is mandatory). Only the program's upgrade authority can initialize the vault, so it can't be front-run. Liquidation with a custom mark price needs the keeper. |
| Governance | The admin is a multisig (Squads vault). Config changes go through `propose_config`, wait a timelock (24h minimum on mainnet builds), then anyone can `apply_config`. A guardian key can pause new risk and veto a pending change. Only the admin can unpause. Keeper attestations are capped per fill (`max_attested_pnl_usdc`). |
| Upgrades | The deploy script hands the program's upgrade authority to the same multisig right after init. |
| Engine live mode | Refuses to start live unless auth is enforced, a fixed keeper key is set, live venue keys exist and at least one live venue has a cap above 0. Paper-money routes (`/api/deposit`, `/api/reset`, test-leg-risk and so on) are disabled in live mode. New accounts start at $0. Every live fill is attested on-chain to the user's own margin account, net of fees. |
| Custody map and caps | `PRIME_VENUE_CAPS_USD` caps open exposure per venue. Quotes and orders that would breach a cap are refused (409). The Risk tab shows where funds sit, who controls them, and exposure against each cap. |
| Savings receipt | Each order shows the saving in bps and USD versus the best single venue. |
| CI | `.github/workflows/ci.yml` runs engine tests, the web build, Rust tests (mainnet and devnet features) and a reproducible `cargo build-sbf` with the `.so` sha256 as an artifact. |
| Deploy pipeline | `.github/workflows/deploy-mainnet.yml` runs the whole deploy from GitHub Actions, so nothing runs on a laptop. |
| Admin CLI | `pnpm --filter @prime-broker/engine vault:admin status | init | pause | unpause | propose | apply | cancel`. `propose` prints a base58 message to import into Squads. |

## Known gaps (decide before turning live on)

1. **Unaudited program.** Keep `PRIME_VENUE_CAPS_USD` and `max_attested_pnl_usdc` small until an audit.
2. **Live orders only on Pacifica and Backpack.** Phoenix CPI market and seat accounts are not wired. Bullet, Velocity, Jupiter Perps and GMTrade are price feeds only and have no on-chain venue code, so they can't be attested. Give them a cap of 0 in live mode.
3. **Liquidator bounty** is computed but not paid out. It stays in the vault.
4. **Hosting.** Render's free plan sleeps and has no disk. Live mode needs a paid instance and `DATABASE_URL` (Postgres). Run one engine instance only.
5. **Devnet vault must be re-initialized.** The config account grew to 512 bytes.

## What only you can do, in order

### 1. Create the keys (5 minutes, all free)

| Key | Where it lives | Used for |
| --- | --- | --- |
| **Admin multisig** | Create a Squads vault at app.squads.so with at least 2 of 3 signers. Its *vault address* is `ADMIN_MULTISIG`. | Config changes, unpause, program upgrades |
| **Guardian** | Either a dedicated keypair kept offline (fastest pause: one command), or a second Squads vault with a 1-of-N threshold if you want Ledger signing. Its address is `GUARDIAN_PUBKEY`. | Emergency pause and veto |
| **Keeper** | `solana-keygen new -o keeper.json`. Its public key is `KEEPER_PUBKEY`; the file's contents go only into the engine host as `SOLANA_KEEPER_SECRET_KEY`. | Attesting fills, liquidations |
| **Deployer** | Any fresh keypair. | Paying for the deploy. It is the upgrade authority for about a minute, until the script hands it to the multisig. |
| **Program keypair** | Must match `declare_id!` in `programs/prime-vault/src/lib.rs` (`4Xq62F6CTHKGELMntrtNB6wmRVzqVorWb5k1gdRyMr7h`). If that keypair is lost, generate a new one and change `declare_id!` and `PRIME_VAULT_PROGRAM_ID` to its address in one commit. | Program address |

Never paste a secret key into chat, an issue or a PR.

### 2. Fund wallets

- Deployer: **about 1.5 SOL** (about 1.1 SOL of program rent plus fees and headroom).
- Keeper: **about 0.05 SOL** for transaction fees. Top up as volume grows.

### 3. Rehearse on devnet first

Run `scripts/deploy-devnet.sh` (builds with `--features devnet`: 60s minimum timelock, devnet USDC).
Do one deposit, one paper order, one withdraw, then `vault:admin pause` and `unpause`.

### 4. GitHub environment

Repo **Settings → Environments → New environment** named `mainnet`. Add yourself (and ideally a second
person) as required reviewers. Add these environment secrets:

- `DEPLOYER_KEYPAIR_JSON`: the deployer keypair file contents (JSON array)
- `PROGRAM_KEYPAIR_JSON`: the program keypair file contents
- `SOLANA_MAINNET_RPC_URL`: a Helius mainnet URL

### 5. Deploy

**Actions → "Deploy prime-vault to mainnet" → Run workflow**, with the multisig, guardian and keeper
public keys and a PnL cap per fill (start with 2000). The run builds, deploys, initializes and hands
upgrades to the multisig, then prints the vault status. Afterwards, delete `DEPLOYER_KEYPAIR_JSON`
from the environment and sweep the deployer's leftover SOL.

Check on Solscan that the program's upgrade authority is the multisig.

### 6. Engine host (Render) in paper mode first

Upgrade the Render service to a paid instance, add a Postgres database, then set:

| Variable | Value |
| --- | --- |
| `SOLANA_RPC_URL` | Helius mainnet URL |
| `PRIME_VAULT_PROGRAM_ID` | the program id from step 5 |
| `SOLANA_KEEPER_SECRET_KEY` | keeper keypair contents |
| `DATABASE_URL` | Render Postgres internal URL |
| `VITE_PRIVY_APP_ID`, `PRIVY_APP_SECRET` | from the Privy dashboard |
| `PRIME_AUTH_MODE` | `enforce` |

Click **Manual Deploy**. The Vault tab should show the governance panel with your admin, guardian,
keeper, timelock and "not paused".

### 7. Turn live trading on

Only after step 6 looks right:

| Variable | Value |
| --- | --- |
| `PRIME_EXECUTION_MODE` | `live` |
| Pacifica | `PACIFICA_ACCOUNT`, `PACIFICA_AGENT_WALLET`, `PACIFICA_AGENT_PRIVATE_KEY` (agent key, trade only) |
| Backpack | `BACKPACK_API_KEY`, `BACKPACK_API_SECRET` (withdrawals disabled on the key) |
| `PRIME_VENUE_CAPS_USD` | e.g. `pacifica:2000,backpack:2000` (every other venue stays 0) |
| `PRIME_LIVE_MAX_NOTIONAL_USD` | e.g. `250` per order to start |

Fund the omnibus venue accounts with USDC up to the caps. Redeploy.

### 8. Smoke test with real money

1. Deposit $20 USDC from a Privy wallet. Confirm the vault USDC balance and your margin account on Solscan.
2. Place a $25 order. Check the savings receipt, the venue fill, and the attestation transaction.
3. Close it, then withdraw. Confirm USDC is back in the wallet.

### Rollback

- **Something looks wrong:** the guardian runs `vault:admin pause --signer guardian.json` (or, for a Squads guardian, `vault:admin pause --as guardian` and signs the printed message in Squads). Deposits, attestations
  and Phoenix CPI stop at once; withdrawals keep working. Set `PRIME_EXECUTION_MODE=paper` on Render.
- **Bad config change pending:** the guardian or admin runs `vault:admin cancel` before the timelock ends.
- **Unpause:** `vault:admin unpause` prints a Squads message for the admin multisig to sign.
- **Change config:** `vault:admin propose ...` prints a Squads message; sign it in Squads,
  wait the timelock, then `vault:admin apply --signer any-payer.json`.
