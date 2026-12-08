import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_ENV_PATH = path.resolve(__dirname, "../../../.env");

if (existsSync(ROOT_ENV_PATH)) {
  const raw = readFileSync(ROOT_ENV_PATH, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (key && val !== "" && process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

if (
  process.env.HELIUS_API_KEY &&
  (!process.env.SOLANA_RPC_URL || process.env.SOLANA_RPC_URL.includes("YOUR_HELIUS_API_KEY"))
) {
  process.env.SOLANA_RPC_URL = `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`;
} else if (process.env.SOLANA_RPC_URL?.includes("YOUR_HELIUS_API_KEY")) {
  delete process.env.SOLANA_RPC_URL;
}
