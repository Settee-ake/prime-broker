import { useEffect, useState } from "react";

interface AssetLine {
  label: string;
  usd: number;
  source: "onchain" | "engine";
}

interface SolvencyEpoch {
  epoch: number;
  timestamp: number;
  merkleRoot: string;
  userCount: number;
  totalLiabilitiesUsd: number;
  totalAssetsUsd: number;
  assets: AssetLine[];
  coverageRatioPct: number | null;
  solvent: boolean;
  onchainAttestation?: { signature: string; explorerUrl: string } | null;
}

interface InclusionProof {
  epoch: number;
  owner: string;
  equityE6: string;
  leaf: string;
  siblings: string[];
  merkleRoot: string;
}

const fmtUsd = (n: number) =>
  `$${n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function sha256Hex(...parts: Uint8Array[]): Promise<string> {
  const total = parts.reduce((s, p) => s + p.length, 0);
  const buf = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    buf.set(p, off);
    off += p.length;
  }
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Independent in-browser recomputation of the Merkle root (same rules as the engine). */
async function verifyProofLocally(p: InclusionProof): Promise<boolean> {
  const enc = new TextEncoder();
  let node = await sha256Hex(new Uint8Array([0]), enc.encode(`${p.epoch}:${p.owner}:${p.equityE6}`));
  if (node !== p.leaf) return false;
  for (const s of p.siblings) {
    const [lo, hi] = node <= s ? [node, s] : [s, node];
    node = await sha256Hex(new Uint8Array([1]), hexToBytes(lo), hexToBytes(hi));
  }
  return node === p.merkleRoot;
}

export function SolvencyPanel(props: { owner?: string; onNotify: (msg: string) => void }) {
  const [latest, setLatest] = useState<SolvencyEpoch | null>(null);
  const [history, setHistory] = useState<SolvencyEpoch[]>([]);
  const [proof, setProof] = useState<InclusionProof | null>(null);
  const [verified, setVerified] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch("/api/solvency");
        if (!res.ok) return;
        const data = await res.json();
        setLatest(data.latest);
        setHistory(data.history ?? []);
      } catch {
        // non-fatal
      }
    };
    load();
    const id = setInterval(load, 15_000);
    return () => clearInterval(id);
  }, []);

  const handleVerify = async () => {
    setError(null);
    setVerified(null);
    try {
      const q = props.owner ? `?owner=${encodeURIComponent(props.owner)}` : "";
      const res = await fetch(`/api/solvency/proof${q}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "No proof available");
      setProof(data);
      const ok = await verifyProofLocally(data);
      setVerified(ok);
      props.onNotify(
        ok
          ? `Your balance is included in solvency epoch #${data.epoch} (root verified in your browser)`
          : "Merkle proof did NOT verify"
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const card = {
    background: "var(--bg-elevated)",
    border: "1px solid var(--border)",
    borderRadius: 8,
    padding: "8px 10px",
  } as const;

  return (
    <div className="bp-panel-body animate-in" style={{ overflowY: "auto", gap: 12, display: "flex", flexDirection: "column" }}>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 8 }}>
        <div style={card}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Status</div>
          <div className={`mono ${latest?.solvent ? "c-green" : "c-red"}`} style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {latest ? (latest.solvent ? "SOLVENT" : "UNDER-COLLATERALIZED") : "—"}
          </div>
        </div>
        <div style={card}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Total Assets</div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {latest ? fmtUsd(latest.totalAssetsUsd) : "—"}
          </div>
        </div>
        <div style={card}>
          <div className="c-low" style={{ fontSize: 10.5 }}>User Net Equities ({latest?.userCount ?? 0})</div>
          <div className="mono" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {latest ? fmtUsd(latest.totalLiabilitiesUsd) : "—"}
          </div>
        </div>
        <div style={card}>
          <div className="c-low" style={{ fontSize: 10.5 }}>Coverage</div>
          <div className="mono c-green" style={{ fontSize: 14, fontWeight: 700, marginTop: 2 }}>
            {latest?.coverageRatioPct != null ? `${latest.coverageRatioPct.toFixed(1)}%` : "—"}
          </div>
        </div>
      </div>

      <div style={{ ...card, padding: 10 }}>
        <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6 }}>
          Epoch #{latest?.epoch ?? "—"} Merkle Root
        </div>
        <div className="mono" style={{ fontSize: 10.5, wordBreak: "break-all" }}>{latest?.merkleRoot ?? "—"}</div>
        {latest?.onchainAttestation && (
          <div className="mono" style={{ fontSize: 10.5, marginTop: 4 }}>
            On-chain memo:{" "}
            <a href={latest.onchainAttestation.explorerUrl} target="_blank" rel="noreferrer">
              {latest.onchainAttestation.signature.slice(0, 20)}…
            </a>
          </div>
        )}
        <div className="bp-kv-list mono" style={{ marginTop: 8 }}>
          {latest?.assets.map((a) => (
            <div className="bp-kv" key={a.label}>
              <span className="bp-kv-k">
                {a.label}{" "}
                <span className={a.source === "onchain" ? "c-green" : "c-low"} style={{ fontSize: 10 }}>
                  [{a.source === "onchain" ? "on-chain" : "engine-reported"}]
                </span>
              </span>
              <span>{fmtUsd(a.usd)}</span>
            </div>
          ))}
        </div>
      </div>

      <div style={{ ...card, padding: 10 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 6 }}>
          <span style={{ fontWeight: 700, fontSize: 12 }}>Verify My Balance</span>
          <button className="bp-seg-tab" style={{ color: "var(--green)" }} onClick={handleVerify}>
            Fetch &amp; Verify Proof
          </button>
        </div>
        <div className="c-low" style={{ fontSize: 11 }}>
          Downloads your Merkle inclusion proof and recomputes the root in your browser with WebCrypto, so the engine can't
          drop or shrink your balance without the root changing.
        </div>
        {error && <div className="c-red" style={{ fontSize: 11, marginTop: 6 }}>{error}</div>}
        {proof && (
          <div className="mono" style={{ fontSize: 10.5, marginTop: 6, wordBreak: "break-all" }}>
            <div className={verified ? "c-green" : "c-red"}>
              {verified ? "✓ Proof verified" : "✗ Proof failed"} · epoch #{proof.epoch} · equity{" "}
              {fmtUsd(Number(proof.equityE6) / 1_000_000)} · {proof.siblings.length} sibling hash(es)
            </div>
            <div className="c-low">Leaf: {proof.leaf}</div>
          </div>
        )}
      </div>

      <div style={{ ...card, padding: 10 }}>
        <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 6 }}>Attestation Log</div>
        <div className="mono" style={{ fontSize: 10.5, display: "flex", flexDirection: "column", gap: 3 }}>
          {history.map((e) => (
            <div key={e.epoch} style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
              <span>#{e.epoch} {new Date(e.timestamp).toLocaleTimeString()}</span>
              <span className="c-low">{e.merkleRoot.slice(0, 16)}…</span>
              <span className={e.solvent ? "c-green" : "c-red"}>
                {e.coverageRatioPct != null ? `${e.coverageRatioPct.toFixed(1)}%` : "n/a"}
              </span>
            </div>
          ))}
          {history.length === 0 && <span className="c-low">First epoch pending…</span>}
        </div>
      </div>
    </div>
  );
}
