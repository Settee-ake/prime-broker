# Deploying a permanent public HTTPS URL

> Going live on Solana mainnet (program deploy, keys, live trading env)? See [docs/MAINNET_LAUNCH.md](docs/MAINNET_LAUNCH.md).

The engine serves everything from one port: the built web terminal, `/api/*` and the `/ws` live feed.
The `Dockerfile` builds both packages and runs the engine; state lives in `/data` (mount a volume there).

## Option A: Render (easiest, Blueprint)

1. Open **https://render.com/deploy?repo=https://github.com/Settee-ake/prime-broker** (or Render dashboard → **New → Blueprint** → select the repo). It reads `render.yaml` and uses the free plan.
2. Fill the secrets it asks for (at minimum `HELIUS_API_KEY`; add `SOLANA_KEEPER_SECRET_KEY` for on-chain keeper txs).
3. For Privy, set `VITE_PRIVY_APP_ID` (needed at **build** time; Render passes env vars as Docker build args) and `PRIVY_APP_SECRET`, then set `PRIME_AUTH_MODE=enforce`. Dashboard settings are in [docs/PRIVY.md](docs/PRIVY.md).
4. Optional: Settings → Custom Domains.

## Option B: Fly.io

```bash
fly launch --no-deploy --copy-config
fly volumes create prime_state --size 1
fly secrets set HELIUS_API_KEY=... SOLANA_KEEPER_SECRET_KEY='[..64 bytes..]' PRIVY_APP_SECRET=...
fly deploy --build-arg VITE_PRIVY_APP_ID=<privy app id>
fly certs add prime.yourdomain.xyz   # optional custom domain
```

## Option C: any Docker host / Railway

```bash
docker build --build-arg VITE_PRIVY_APP_ID=<id> -t prime-broker .
docker run -p 8787:8787 -v prime-state:/data --env-file .env prime-broker
```
Railway: "Deploy from GitHub repo" detects the Dockerfile; add a volume at `/data` and the env vars above.

## Environment reference

| Variable | Purpose |
| --- | --- |
| `HELIUS_API_KEY` / `SOLANA_RPC_URL` | Mainnet RPC (engine never exposes the key to the browser) |
| `SOLANA_KEEPER_SECRET_KEY` | Keeper key as Solana CLI JSON array or base58 (instead of a keypair file) |
| `PRIME_VAULT_PROGRAM_ID` | Deployed `prime_vault.so` program id |
| `VITE_PRIVY_APP_ID` (build arg) + `PRIVY_APP_SECRET` | Privy login + server-side wallet binding (see docs/PRIVY.md) |
| `PRIVY_VERIFICATION_KEY` | Optional pinned Privy JWT verification key (otherwise JWKS) |
| `PRIME_AUTH_MODE` | `enforce` (JWT on every write route) or `demo` (judge/guest mode) |
| `PRIME_STATE_FILE` | Ledger persistence path (`/data/.prime-state.json` in the image) |
| `DATABASE_URL` / `REDIS_URL` | Optional Postgres or Redis ledger store instead of the file (see README) |
| `PRIME_EXECUTION_MODE` | `paper` (default) or `live`; live also needs a keeper key and `PRIME_VENUE_CAPS_USD` |
| `PRIME_VENUE_CAPS_USD` | Per-venue exposure caps, e.g. `pacifica:2000,backpack:2000` (live default is 0) |
| `SOLVENCY_EPOCH_MS`, `SOLVENCY_ONCHAIN_MEMO` | Proof-of-Solvency cadence; `1` posts each Merkle root via SPL Memo |
