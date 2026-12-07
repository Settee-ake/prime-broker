#!/usr/bin/env bash
set -euo pipefail

export PATH="/home/ubuntu/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROGRAM_SO="$ROOT_DIR/programs/prime-vault/target/deploy/prime_vault.so"
PROGRAM_KEYPAIR="${PROGRAM_KEYPAIR:-$HOME/.config/solana/prime-vault-program.json}"
DEPLOYER_KEYPAIR="${DEPLOYER_KEYPAIR:-$HOME/.config/solana/id.json}"
RPC_URL="${SOLANA_MAINNET_RPC_URL:-https://api.mainnet-beta.solana.com}"

echo "==> Building prime-vault SBFv3 binary..."
cargo build-sbf --manifest-path "$ROOT_DIR/programs/prime-vault/Cargo.toml"

echo "==> Deployer pubkey & Mainnet balance:"
PUBKEY="$(solana-keygen pubkey "$DEPLOYER_KEYPAIR")"
echo "Deployer: $PUBKEY"
solana balance "$PUBKEY" --url "$RPC_URL"

echo "==> Deploying prime_vault.so to Solana Mainnet-Beta (~1.1 SOL rent)..."
solana program deploy "$PROGRAM_SO" \
  --program-id "$PROGRAM_KEYPAIR" \
  --keypair "$DEPLOYER_KEYPAIR" \
  --url "$RPC_URL" \
  --with-compute-unit-price 50000

PROGRAM_ID="$(solana-keygen pubkey "$PROGRAM_KEYPAIR")"
echo "==> Deployed Prime Vault on Solana Mainnet-Beta!"
echo "Program ID: $PROGRAM_ID"
echo "Explorer:   https://solscan.io/account/$PROGRAM_ID"
echo ""
echo "Start engine on Mainnet:"
echo "  SOLANA_RPC_URL=$RPC_URL PRIME_VAULT_PROGRAM_ID=$PROGRAM_ID pnpm dev:engine"
