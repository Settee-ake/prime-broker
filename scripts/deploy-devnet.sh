#!/usr/bin/env bash
set -euo pipefail

export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PROGRAM_SO="$ROOT_DIR/programs/prime-vault/target/deploy/prime_vault.so"
PROGRAM_KEYPAIR="${PROGRAM_KEYPAIR:-$HOME/.config/solana/prime-vault-program.json}"
DEPLOYER_KEYPAIR="${DEPLOYER_KEYPAIR:-$HOME/.config/solana/devnet-deployer.json}"

echo "==> Building prime-vault SBF binary..."
cargo build-sbf --manifest-path "$ROOT_DIR/programs/prime-vault/Cargo.toml" --features devnet

echo "==> Checking Devnet deployer balance..."
PUBKEY="$(solana-keygen pubkey "$DEPLOYER_KEYPAIR")"
echo "Deployer: $PUBKEY"
solana balance "$PUBKEY" --url https://api.devnet.solana.com

echo "==> Deploying prime_vault.so to Solana Devnet..."
solana program deploy "$PROGRAM_SO" \
  --program-id "$PROGRAM_KEYPAIR" \
  --keypair "$DEPLOYER_KEYPAIR" \
  --url https://api.devnet.solana.com

echo "==> Done! Run engine against Devnet with:"
echo "SOLANA_RPC_URL=https://api.devnet.solana.com pnpm dev:engine"
