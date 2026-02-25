import { useState, useEffect, useRef, useCallback, createContext, useContext } from "react";

// ─── @stellar/freighter-api v6 correct imports ────────────────────────────────
//
//  BREAKING CHANGES from v1 → v6:
//  ┌─────────────────────────────────────────────────────────────────────────┐
//  │  v1.x (OLD)                  │  v6.x (INSTALLED)                       │
//  │  getPublicKey() → string     │  getAddress() → { address: string }     │
//  │  isConnected() → boolean     │  isConnected() → { isConnected: bool }  │
//  │  isAllowed()  → boolean      │  isAllowed()  → { isAllowed: bool }     │
//  │  getNetwork() → string       │  getNetwork() → { network, passphrase } │
//  │  signTx(xdr, pass) → string  │  signTx(xdr, opts) → { signedTxXdr }   │
//  └─────────────────────────────────────────────────────────────────────────┘
//
//  Every function now returns a RESULT OBJECT, not a raw primitive.
//  Always destructure the result before use!
//
import {
  isConnected,          // () => Promise<{ isConnected: boolean }>
  isAllowed,            // () => Promise<{ isAllowed: boolean }>
  requestAccess,        // () => Promise<{ address: string }>
  getAddress,           // () => Promise<{ address: string }>   ← replaces getPublicKey
  getNetwork,           // () => Promise<{ network: string, networkPassphrase: string }>
  signTransaction as freighterSign, // (xdr, opts?) => Promise<{ signedTxXdr: string }>
} from "@stellar/freighter-api";

import "./StellarDapp.css";

// ─── Context ──────────────────────────────────────────────────────────────────

const FreighterContext = createContext({
  address: null,
  network: null,
  status: "idle",
  error: null,
  connect: async () => { },
  disconnect: () => { },
  signTransaction: async () => { },
});

function useFreighter() {
  return useContext(FreighterContext);
}

// ─── FreighterProvider ────────────────────────────────────────────────────────

function FreighterProvider({ children }) {
  const [address, setAddress] = useState(null);
  const [network, setNetwork] = useState(null);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState(null);

  // Auto-reconnect if already authorized
  useEffect(() => {
    (async () => {
      try {
        // v6: isAllowed() returns { isAllowed: boolean }
        const allowedResult = await isAllowed();
        if (!allowedResult?.isAllowed) return;

        // v6: getAddress() returns { address: string }  (replaces getPublicKey)
        const addrResult = await getAddress();
        if (!addrResult?.address) return;

        // v6: getNetwork() returns { network: string, networkPassphrase: string }
        const netResult = await getNetwork();

        setAddress(addrResult.address);
        setNetwork(netResult?.network || "TESTNET");
        setStatus("connected");
      } catch (_e) {
        // not yet authorized — silent
      }
    })();
  }, []);

  const connect = useCallback(async () => {
    setStatus("connecting");
    setError(null);
    try {
      // v6: isConnected() returns { isConnected: boolean }
      const connResult = await isConnected();
      if (!connResult?.isConnected) throw new Error("FREIGHTER_NOT_FOUND");

      // Open Freighter popup; v6: requestAccess() returns { address: string }
      const accessResult = await requestAccess();
      if (accessResult?.error) throw new Error(accessResult.error.message || "Access denied");

      // v6: getAddress() returns { address: string }  — use after access granted
      const addrResult = await getAddress();
      const pk = addrResult?.address;
      if (!pk || typeof pk !== "string" || pk.length < 10) {
        throw new Error("Could not retrieve public key. Make sure Freighter is unlocked.");
      }

      // v6: getNetwork() returns { network: string, networkPassphrase: string }
      const netResult = await getNetwork();
      const net = netResult?.network || "";
      if (net && !String(net).toLowerCase().includes("test")) {
        throw new Error("Switch Freighter to Testnet and try again.");
      }

      setAddress(pk);
      setNetwork(net || "TESTNET");
      setStatus("connected");
      setError(null);
    } catch (err) {
      const msg = String(err?.message || err);
      if (msg === "FREIGHTER_NOT_FOUND") {
        setError("FREIGHTER_NOT_FOUND");
      } else if (/declined|rejected|cancelled|denied/i.test(msg)) {
        setError("You rejected the request in Freighter. Try again.");
      } else {
        setError(msg);
      }
      setStatus("error");
    }
  }, []);

  const disconnect = useCallback(() => {
    setAddress(null);
    setNetwork(null);
    setStatus("idle");
    setError(null);
  }, []);

  // v6: signTransaction(xdr, opts?) returns { signedTxXdr: string, signerAddress: string }
  const signTransaction = useCallback(async (xdr) => {
    const result = await freighterSign(xdr, {
      networkPassphrase: "Test SDF Network ; September 2015",
    });

    // v6 returns an error field on the result object instead of throwing
    if (result?.error) {
      throw new Error(result.error.message || "Freighter signing error");
    }

    const signedXdr = result?.signedTxXdr;
    if (!signedXdr || typeof signedXdr !== "string") {
      throw new Error("Freighter did not return a signed XDR.");
    }
    return signedXdr;
  }, []);

  return (
    <FreighterContext.Provider
      value={{ address, network, status, error, connect, disconnect, signTransaction }}
    >
      {children}
    </FreighterContext.Provider>
  );
}

// ─── Stellar / Horizon helpers ────────────────────────────────────────────────

const HORIZON_URL = "https://horizon-testnet.stellar.org";
const NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
const STELLAR_EXPERT = "https://stellar.expert/explorer/testnet/tx";

async function horizonFetch(path) {
  const res = await fetch(HORIZON_URL + path, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    const err = new Error("Horizon " + res.status);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function ensureStellarBase() {
  if (window.StellarBase) return window.StellarBase;
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/stellar-base/11.0.1/stellar-base.min.js";
    s.onload = () => resolve(window.StellarBase);
    s.onerror = () => reject(new Error("Failed to load stellar-base"));
    document.head.appendChild(s);
  });
}

async function buildPaymentXdr(senderAddress, receiverAddress, amount, memo) {
  const SB = await ensureStellarBase();
  const account = await horizonFetch("/accounts/" + senderAddress);
  const txAcc = new SB.Account(senderAddress, account.sequence);

  let builder = new SB.TransactionBuilder(txAcc, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  }).addOperation(
    SB.Operation.payment({
      destination: receiverAddress.trim(),
      asset: SB.Asset.native(),
      amount: parseFloat(amount).toFixed(7),
    })
  ).setTimeout(180);

  if (memo && memo.trim()) builder = builder.addMemo(SB.Memo.text(memo.trim()));
  return builder.build().toEnvelope().toXDR("base64");
}

async function submitSignedXdr(signedXdr) {
  const res = await fetch(HORIZON_URL + "/transactions", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "tx=" + encodeURIComponent(signedXdr),
  });
  const json = await res.json();
  if (!res.ok) {
    const rc = json?.extras?.result_codes;
    const msg = rc
      ? [rc.transaction].concat(rc.operations || []).filter(Boolean).join(" / ")
      : json?.title || "Submission failed";
    throw new Error(msg);
  }
  return json;
}

async function fetchXlmPrice() {
  try {
    const r = await fetch("https://api.coinbase.com/v2/prices/XLM-USD/spot");
    const json = await r.json();
    return parseFloat(json.data.amount);
  } catch (_e) {
    return null;
  }
}

function isValidStellarKey(key) {
  return /^G[A-Z2-7]{55}$/.test((key || "").trim());
}

function shortAddr(a) {
  return a ? a.slice(0, 6) + "…" + a.slice(-4) : "";
}

// ─── StatusBox ────────────────────────────────────────────────────────────────

function StatusBox({ s }) {
  if (!s) return null;
  const cls = s.type === "loading" ? "ld" : s.type === "success" ? "ok" : "er";
  return (
    <div className={"st " + cls}>
      {s.type === "loading"
        ? <div className="spin" />
        : <div className="si">{s.type === "success" ? "✓" : "✕"}</div>}
      <div className="sb">
        <div className="stl">{s.title}</div>
        {s.sub && <div className="ssu">{s.sub}</div>}
        {s.hash && (
          <>
            <div className="shash">{s.hash}</div>
            <a className="sl" href={STELLAR_EXPERT + "/" + s.hash} target="_blank" rel="noreferrer">
              View on Stellar Expert ↗
            </a>
          </>
        )}
      </div>
    </div>
  );
}

// ─── AuroraCanvas ─────────────────────────────────────────────────────────────

function AuroraCanvas() {
  const ref = useRef(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c.getContext("2d");
    let animId, blobs, W, H;

    function hexA(h, a) {
      const r = parseInt(h.slice(1, 3), 16);
      const g = parseInt(h.slice(3, 5), 16);
      const b = parseInt(h.slice(5, 7), 16);
      return `rgba(${r},${g},${b},${a})`;
    }

    function init() {
      W = c.width = window.innerWidth;
      H = c.height = window.innerHeight;
      blobs = [
        { x: W * .12, y: H * .28, r: Math.min(W, H) * .44, vx: .18, vy: .10, c: "#0ff4c6", a: .12 },
        { x: W * .78, y: H * .62, r: Math.min(W, H) * .52, vx: -.13, vy: -.09, c: "#7b2ff7", a: .10 },
        { x: W * .50, y: H * .18, r: Math.min(W, H) * .34, vx: .10, vy: .14, c: "#4cc9f0", a: .08 },
        { x: W * .22, y: H * .78, r: Math.min(W, H) * .36, vx: .14, vy: -.10, c: "#f72585", a: .06 },
        { x: W * .88, y: H * .18, r: Math.min(W, H) * .28, vx: -.15, vy: .12, c: "#0ff4c6", a: .07 },
      ];
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      for (let i = 0; i < blobs.length; i++) {
        const b = blobs[i];
        const g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
        g.addColorStop(0, hexA(b.c, b.a));
        g.addColorStop(1, "transparent");
        ctx.beginPath();
        ctx.arc(b.x, b.y, b.r, 0, Math.PI * 2);
        ctx.fillStyle = g;
        ctx.fill();
        b.x += b.vx; b.y += b.vy;
        if (b.x < -b.r * .4 || b.x > W + b.r * .4) b.vx *= -1;
        if (b.y < -b.r * .4 || b.y > H + b.r * .4) b.vy *= -1;
      }
      animId = requestAnimationFrame(draw);
    }

    init(); draw();
    window.addEventListener("resize", init);
    return () => { cancelAnimationFrame(animId); window.removeEventListener("resize", init); };
  }, []);

  return <canvas ref={ref} id="aurora" />;
}

// ─── Stars ────────────────────────────────────────────────────────────────────

function Stars() {
  const stars = Array.from({ length: 80 }, (_, i) => ({
    id: i,
    sz: Math.random() * 2 + .5,
    l: Math.random() * 100,
    t: Math.random() * 100,
    d: 2 + Math.random() * 4,
    dl: Math.random() * 5,
    lo: .05 + Math.random() * .1,
    hi: .4 + Math.random() * .5,
  }));

  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 0, pointerEvents: "none" }}>
      {stars.map(s => (
        <div key={s.id} className="star" style={{
          width: s.sz, height: s.sz,
          left: s.l + "%", top: s.t + "%",
          "--d": s.d + "s", "--dl": s.dl + "s", "--lo": s.lo, "--hi": s.hi,
        }} />
      ))}
    </div>
  );
}

// ─── DisconnectedView ─────────────────────────────────────────────────────────

function DisconnectedView() {
  const { connect, status, error } = useFreighter();
  const loading = status === "connecting";

  return (
    <div className="card">
      <div className="ey">STELLAR TESTNET</div>
      <h1 className="ttl">Send <span className="xlm">XLM</span></h1>
      <p className="sub">Fast, borderless payments on the Stellar network. No middlemen, no borders.</p>
      <div className="dw"><span className="dm">◈</span></div>
      <p className="hint">
        Connect your Freighter wallet to view your live balance and send XLM to anyone on Stellar.
      </p>
      <button className="btn btn-o" onClick={connect} disabled={loading}>
        {loading ? "⚡ Connecting…" : "⚡ Connect Freighter"}
      </button>
      {error && (
        <>
          <StatusBox s={{
            type: "error",
            title: "Connection failed",
            sub: error === "FREIGHTER_NOT_FOUND"
              ? "Freighter extension not detected. Install it first."
              : error,
          }} />
          {error === "FREIGHTER_NOT_FOUND" && (
            <p className="ih">
              1. Install Freighter from{" "}
              <a href="https://www.freighter.app/" target="_blank" rel="noreferrer">freighter.app →</a>
              <br />2. Create / import a wallet inside Freighter
              <br />3. Set network to <b>Testnet</b> in Freighter settings
              <br />4. <b>Refresh this page</b> and try again
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ─── BalanceCard ──────────────────────────────────────────────────────────────

function BalanceCard({ refreshKey }) {
  const { address, network, disconnect } = useFreighter();
  const [balance, setBalance] = useState(null);
  const [usdLine, setUsdLine] = useState("Loading price…");
  const [sequence, setSequence] = useState("—");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!address) return;
    setLoading(true);
    horizonFetch("/accounts/" + address)
      .then(acc => {
        const xlm = acc.balances.find(b => b.asset_type === "native");
        const bal = xlm
          ? parseFloat(xlm.balance).toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 })
          : "0.0000";
        setBalance(bal);
        setSequence(String(acc.sequence).slice(-6) + "…");
        return bal;
      })
      .then(bal => fetchXlmPrice().then(price => {
        if (price) {
          const num = parseFloat(bal.replace(/,/g, ""));
          setUsdLine(`≈ $${(num * price).toFixed(2)} USD  ·  1 XLM = $${price.toFixed(4)}`);
        } else setUsdLine("Price unavailable");
      }))
      .catch(err => {
        if (err.status === 404) { setBalance("0.0000"); setSequence("New"); setUsdLine(""); }
        else setBalance("Error");
      })
      .finally(() => setLoading(false));
  }, [address, refreshKey]);

  return (
    <div className="card">
      <div className="ey">STELLAR TESTNET</div>
      <h1 className="ttl">Send <span className="xlm">XLM</span></h1>
      <p className="sub">Fast, borderless payments on the Stellar network.</p>
      <div style={{ margin: ".6rem 0 1.25rem" }}>
        <div className="brow">
          <span className="bnum">{loading ? "…" : (balance || "—")}</span>
          <span className="bcur">XLM</span>
        </div>
        <div className="busd">{usdLine}</div>
        <div className="adr">{address}</div>
        <div className="chips">
          <div className="chip"><span className="clbl">NETWORK</span><span className="cval">{network || "Testnet"}</span></div>
          <div className="chip"><span className="clbl">STATUS</span><span className="cval"><span className="cdot" />Active</span></div>
          <div className="chip"><span className="clbl">SEQUENCE</span><span className="cval">{sequence}</span></div>
        </div>
      </div>
      <button className="dc" onClick={disconnect}>✕ Disconnect</button>
    </div>
  );
}

// ─── PaymentForm ──────────────────────────────────────────────────────────────

function PaymentForm({ onSuccess }) {
  const { address, signTransaction } = useFreighter();
  const [receiver, setReceiver] = useState("");
  const [amount, setAmount] = useState("");
  const [memo, setMemo] = useState("");
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [txStatus, setTxStatus] = useState(null);

  function validate() {
    const e = {};
    if (!receiver.trim()) { e.receiver = true; e.rm = "Receiver address is required."; }
    else if (!isValidStellarKey(receiver)) { e.receiver = true; e.rm = "Invalid Stellar address."; }
    if (receiver.trim() === address) { e.receiver = true; e.rm = "Cannot send to your own address."; }
    if (!amount || parseFloat(amount) <= 0) e.amount = true;
    return e;
  }

  async function handleSend() {
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) {
      setTxStatus({ type: "error", title: "Validation failed", sub: [e.rm, e.amount ? "Enter a valid amount." : ""].filter(Boolean).join(" ") });
      return;
    }

    setSending(true);
    const amt = parseFloat(amount).toFixed(7);

    try {
      setTxStatus({ type: "loading", title: "Building transaction…", sub: "Preparing Stellar XDR envelope" });
      const xdr = await buildPaymentXdr(address, receiver, amt, memo);

      setTxStatus({ type: "loading", title: "Awaiting signature…", sub: "Approve the transaction in your Freighter extension" });
      // signTransaction in our context already returns the raw signedTxXdr string
      const signedXdr = await signTransaction(xdr);

      setTxStatus({ type: "loading", title: "Broadcasting…", sub: "Submitting to Stellar Testnet via Horizon" });
      const result = await submitSignedXdr(signedXdr);

      setTxStatus({ type: "success", title: `${amt} XLM sent!`, hash: result.hash });
      setReceiver(""); setAmount(""); setMemo("");
      if (onSuccess) setTimeout(onSuccess, 2500);
    } catch (err) {
      const msg = err?.message || String(err);
      setTxStatus({
        type: "error", title: "Transaction failed",
        sub: /declined|rejected|cancelled/i.test(msg) ? "You declined to sign in Freighter." : msg,
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="card v" style={{ animationDelay: ".1s" }}>
      <div className="ey">SEND PAYMENT</div>
      <div className="field">
        <label className="lbl">RECEIVER ADDRESS</label>
        <input
          className={"inp" + (errors.receiver ? " err" : "")}
          value={receiver}
          onChange={e => { setReceiver(e.target.value); setErrors(p => ({ ...p, receiver: false })); }}
          placeholder="GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
        />
      </div>
      <div className="field">
        <label className="lbl">AMOUNT (XLM)</label>
        <input
          className={"inp" + (errors.amount ? " err" : "")}
          type="number" min="0.0000001" step="any"
          value={amount}
          onChange={e => { setAmount(e.target.value); setErrors(p => ({ ...p, amount: false })); }}
          placeholder="0.0000000"
        />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="lbl">MEMO (OPTIONAL)</label>
        <input
          className="inp" value={memo}
          onChange={e => setMemo(e.target.value)}
          placeholder="Payment note…" maxLength={28}
        />
      </div>
      <div className="divider" />
      <button className="btn btn-g" onClick={handleSend} disabled={sending}>
        {sending ? "↑ Sending…" : "↑ SEND XLM"}
      </button>
      <StatusBox s={txStatus} />
    </div>
  );
}

// ─── ConnectedView ────────────────────────────────────────────────────────────

function ConnectedView() {
  const [refreshKey, setRefreshKey] = useState(0);
  return (
    <>
      <BalanceCard refreshKey={refreshKey} />
      <PaymentForm onSuccess={() => setRefreshKey(k => k + 1)} />
      <p className="fc">
        Need testnet XLM?{" "}
        <a href="https://laboratory.stellar.org/#account-creator?network=test" target="_blank" rel="noreferrer">
          Stellar Friendbot →
        </a>
      </p>
    </>
  );
}

// ─── AppInner ─────────────────────────────────────────────────────────────────

function AppInner() {
  const { address, status } = useFreighter();
  return (
    <div>
      <AuroraCanvas />
      <Stars />
      <div className="grain" />
      <nav className="nav">
        <div className="logo"><div className="gem" />Stellar dApp</div>
        <div className="nr">
          <span className="badge">TESTNET</span>
          {address && (
            <div className="wchip">
              <div className="pulse" />
              <span>{shortAddr(address)}</span>
            </div>
          )}
        </div>
      </nav>
      <div className="page">
        <main className="main">
          {status === "connected" ? <ConnectedView /> : <DisconnectedView />}
        </main>
      </div>
    </div>
  );
}

// ─── Root export ──────────────────────────────────────────────────────────────

export default function StellarDapp() {
  return (
    <FreighterProvider>
      <AppInner />
    </FreighterProvider>
  );
}