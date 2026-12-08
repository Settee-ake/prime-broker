#!/usr/bin/env bash
# Mainnet launch: build, deploy, initialize, then hand upgrades to the multisig.
# Full checklist: docs/MAINNET_LAUNCH.md
#
# Required env:
#   ADMIN_MULTISIG   Squads vault address that will own config changes and upgrades
#   GUARDIAN_PUBKEY  key allowed to pause new risk / veto a pending change
#   KEEPER_PUBKEY    public key of SOLANA_KEEPER_SECRET_KEY on the engine host
# Optional env:
#   SOLANA_MAINNET_RPC_URL (default public RPC; use a Helius URL)
#   DEPLOYER_KEYPAIR (default ~/.config/solana/id.json; becomes the temporary upgrade authority)
#   PROGRAM_KEYPAIR  (default ~/.config/solana/prime-vault-program.json; must match declare_id!)
#   MAX_ATTESTED_PNL_USD (default 2000), TIMELOCK_SECS (default 86400)
set -euo pipefail

export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROGRAM_SO="$ROOT_DIR/programs/prime-vault/target/deploy/prime_vault.so"
PROGRAM_KEYPAIR="${PROGRAM_KEYPAIR:-$HOME/.config/solana/prime-vault-program.json}"
DEPLOYER_KEYPAIR="${DEPLOYER_KEYPAIR:-$HOME/.config/solana/id.json}"
RPC_URL="${SOLANA_MAINNET_RPC_URL:-https://api.mainnet-beta.solana.com}"
: "${ADMIN_MULTISIG:?set ADMIN_MULTISIG to the Squads vault address}"
: "${GUARDIAN_PUBKEY:?set GUARDIAN_PUBKEY}"
: "${KEEPER_PUBKEY:?set KEEPER_PUBKEY}"

PROGRAM_ID="$(solana-keygen pubkey "$PROGRAM_KEYPAIR")"
DECLARED_ID="$(grep -o 'declare_id!("[^"]*")' "$ROOT_DIR/programs/prime-vault/src/lib.rs" | cut -d'"' -f2)"
if [[ "$PROGRAM_ID" != "$DECLARED_ID" ]]; then
  echo "Program keypair ($PROGRAM_ID) does not match declare_id! ($DECLARED_ID). Aborting." >&2
  exit 1
fi

echo "==> 1/5 Build (mainnet features: 24h minimum timelock, mainnet USDC)"
cargo build-sbf --manifest-path "$ROOT_DIR/programs/prime-vault/Cargo.toml"
sha256sum "$PROGRAM_SO"

echo "==> 2/5 Deployer balance"
DEPLOYER="$(solana-keygen pubkey "$DEPLOYER_KEYPAIR")"
echo "Deployer: $DEPLOYER"
solana balance "$DEPLOYER" --url "$RPC_URL"

echo "==> 3/5 Deploy (~1.1 SOL rent + fees)"
solana program deploy "$PROGRAM_SO" \
  --program-id "$PROGRAM_KEYPAIR" \
  --keypair "$DEPLOYER_KEYPAIR" \
  --upgrade-authority "$DEPLOYER_KEYPAIR" \
  --url "$RPC_URL" \
  --with-compute-unit-price 50000

echo "==> 4/5 Initialize vault (only the upgrade authority can do this)"
SOLANA_RPC_URL="$RPC_URL" PRIME_VAULT_PROGRAM_ID="$PROGRAM_ID" \
  pnpm --dir "$ROOT_DIR" --filter @prime-broker/engine vault:admin init \
  --authority "$DEPLOYER_KEYPAIR" \
  --admin "$ADMIN_MULTISIG" \
  --guardian "$GUARDIAN_PUBKEY" \
  --keeper "$KEEPER_PUBKEY" \
  --timelock "${TIMELOCK_SECS:-86400}" \
  --max-pnl "${MAX_ATTESTED_PNL_USD:-2000}"

echo "==> 5/5 Hand program upgrades to the multisig"
solana program set-upgrade-authority "$PROGRAM_ID" \
  --new-upgrade-authority "$ADMIN_MULTISIG" \
  --skip-new-upgrade-authority-signer-check \
  --keypair "$DEPLOYER_KEYPAIR" \
  --url "$RPC_URL"

SOLANA_RPC_URL="$RPC_URL" PRIME_VAULT_PROGRAM_ID="$PROGRAM_ID" \
  pnpm --dir "$ROOT_DIR" --filter @prime-broker/engine vault:admin status

echo ""
echo "Deployed: https://solscan.io/account/$PROGRAM_ID"
echo "Next: set PRIME_VAULT_PROGRAM_ID=$PROGRAM_ID and SOLANA_RPC_URL on the engine host (docs/MAINNET_LAUNCH.md)."
