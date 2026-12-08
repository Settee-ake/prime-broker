# Privy onboarding and wallets

How sign-up, wallets and the engine fit together, and what to configure.
Based on Privy's docs (docs.privy.io, `llms.txt`) and the installed SDK types
(`@privy-io/react-auth` 3.52, `@privy-io/node` 0.43).

## Flow

1. **Sign up / log in** (`apps/web/src/PrivyAuth.tsx`): Privy modal with email, Google or a Solana wallet.
   Email and Google users get a self-custodial **Privy embedded Solana wallet** automatically
   (`embeddedWallets.solana.createOnLogin: "users-without-wallets"`); a safety net creates one for older
   accounts that have none.
2. **External wallets**: Phantom, Solflare, Backpack, Jupiter and any Wallet Standard wallet via
   `externalWallets.solana.connectors = toSolanaWalletConnectors()`. Signed-in users can link one from the
   account menu ("Connect external wallet") and switch their trading account between wallets.
3. **Server-side verification** (`packages/engine/src/auth.ts`): every `/api` call carries
   `Authorization: Bearer <access token>` and, when available, `privy-id-token`. The engine verifies the
   access token with `@privy-io/node`'s `verifyAccessToken` (ES256, issuer `privy.io`, audience = app ID)
   against the app JWKS or the pinned `PRIVY_VERIFICATION_KEY`.
4. **User → wallet → account mapping** (`authMiddleware.ts`, `accountStore.ts`): the caller's Solana wallets
   come from the verified identity token, or from the Privy API (`users()._get`, needs `PRIVY_APP_SECRET`).
   A write is only accepted when `owner` is one of those wallets. Each wallet is its own engine account and
   on-chain margin PDA; the ledger records `privyUserId` and `walletKind`. `GET /api/me` returns the
   user's wallets with their accounts.
5. **Funding**: "Add funds" opens Privy's funding flow for USDC on Solana into the active wallet
   (card, exchange or transfer, as enabled in the dashboard). "Copy address" works for manual transfers.
   `GET /api/wallet/balances` shows wallet USDC and SOL and warns when SOL for fees is low.
6. **Vault deposit / withdraw**: the engine builds the unsigned USDC transaction (`/api/vault/build-tx`),
   the wallet signs in the browser (Privy `useSignTransaction` for embedded and external wallets), and the
   engine broadcasts, confirms and credits the ledger once per signature (`/api/vault/submit-tx`).
7. **Orders**: authorized by the verified Privy session bound to the owner wallet, so trading needs no
   wallet popup per order. Venue orders are signed server-side by the engine's venue keys
   (paper mode unless `PRIME_EXECUTION_MODE=live` with `enforce`).

The browser's Solana RPC for Privy's wallet UI goes through the engine relay `POST /api/solana-rpc`
(allow-listed methods only), so the Helius key never reaches the browser.

## Privy dashboard (dashboard.privy.io)

- **Login methods**: enable Email, Google and Wallet (Solana).
- **Wallets → Embedded wallets**: enable **Solana**. Creation is driven by the app config.
- **External wallets / Solana**: on (Phantom, Solflare, Backpack are listed in the modal).
- **User management → Authentication → Advanced**: turn on **"Return user data in an identity token"**.
  The engine then verifies wallet ownership without calling Privy's API.
- **Configuration → App settings → Domains**: add the site origin, for example
  `https://solana-prime-broker.onrender.com` (and `http://localhost:5173` for development).
- **Funding** (optional): enable card / exchange funding for Solana USDC to light up "Add funds".

## Environment (Render → service → Environment)

| Variable | Value |
| --- | --- |
| `VITE_PRIVY_APP_ID` | Privy App ID. Used at **build** time, so redeploy after changing it. |
| `PRIVY_APP_SECRET` | Privy App secret (server only). Fallback wallet lookup. |
| `PRIVY_VERIFICATION_KEY` | Optional. Verification key from App settings; avoids JWKS fetches. |
| `PRIME_AUTH_MODE` | `enforce` once the above are set (`demo` keeps guest trading open). |

In `demo` mode guests can still trade the shared demo account, but a signed-in user is always bound to
their own wallets.
