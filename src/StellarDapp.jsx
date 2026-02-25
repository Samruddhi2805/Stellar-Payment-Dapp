import { useState, useEffect, useRef, useCallback, createContext, useContext } from "react";

import {
  isConnected,
  isAllowed,
  requestAccess,
  getPublicKey,
  getNetwork,
  signTransaction as freighterSign,
} from "@stellar/freighter-api";
import "./StellarDapp.css";

// ─── Context (safe default prevents null-destructure crash) ───────────────────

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

// ─── Helper: unwrap v1 (plain value) or v2 ({ key, error }) response ─────────

function unwrap(raw, keys) {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string" && raw.length > 0) return raw;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "object") {
    if (raw.error) throw new Error(raw.error);
    for (const k of keys) {
      if (raw[k] !== undefined && raw[k] !== null && raw[k] !== "") return raw[k];
    }
  }
  return null;
}

// ─── FreighterProvider ────────────────────────────────────────────────────────

function FreighterProvider({ children }) {
  const [address, setAddress] = useState(null);
  const [network, setNetwork] = useState(null);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState(null);

  // Auto-reconnect if already authorized (no popup)
  useEffect(() => {
    (async () => {
      try {
        const allowedRaw = await isAllowed();
        const allowed = unwrap(allowedRaw, ["isAllowed"]);
        if (!allowed) return;

        const pkRaw = await getPublicKey();
        const pk = unwrap(pkRaw, ["address", "publicKey"]);
        if (!pk) return;

        const netRaw = await getNetwork();
        const net = unwrap(netRaw, ["network", "networkPassphrase", "networkUrl"]);

        setAddress(pk);
        setNetwork(net || "TESTNET");
        setStatus("connected");
      } catch (_e) {
        // silently ignore — not yet authorized
      }
    })();
  }, []);

  const connect = useCallback(async () => {
    setStatus("connecting");
    setError(null);
    try {
      // Step 1 — verify extension is installed
      // isConnected() returns false when not authorized yet (NOT when missing)
      // So we just call it to see if it throws; window check is the real guard
      // ✅ FIXED — direct window check is version-proof
      if (!window.freighter && !window.freighterApi) {
        // Last resort: try calling isConnected to see if extension exists
        try {
          const connRaw = await isConnected();
          const conn = unwrap(connRaw, ["isConnected"]);
          if (conn === null || conn === undefined) throw new Error("not found");
        } catch (_e) {
          throw new Error("FREIGHTER_NOT_FOUND");
        }
      }

      // Step 2 — open Freighter popup → user approves
      const accessRaw = await requestAccess();
      if (accessRaw && typeof accessRaw === "object" && accessRaw.error) {
        throw new Error(accessRaw.error);
      }

      // Step 3 — get the signer public key
      const pkRaw = await getPublicKey();
      const pk = unwrap(pkRaw, ["address", "publicKey"]);
      if (!pk) throw new Error("Could not retrieve public key from Freighter.");

      // Step 4 — confirm Testnet
      const netRaw = await getNetwork();
      const net = unwrap(netRaw, ["network", "networkPassphrase", "networkUrl"]);
      if (net && !String(net).toLowerCase().includes("test")) {
        throw new Error("Wrong network — switch Freighter to Testnet and try again.");
      }

      setAddress(pk);
      setNetwork(net || "TESTNET");
      setStatus("connected");
      setError(null);
    } catch (err) {
      const msg = String(err && err.message ? err.message : err);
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

  // Signer — passes XDR to Freighter extension for user signing
  const signTransaction = useCallback(async (xdr, opts) => {
    const result = await freighterSign(xdr, opts || {});
    if (result && typeof result === "object" && result.error) {
      throw new Error(result.error);
    }
    return typeof result === "object"
      ? (result.signedTxXdr || result.signed_envelope_xdr)
      : result;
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

var HORIZON_URL = "https://horizon-testnet.stellar.org";
var NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
var STELLAR_EXPERT = "https://stellar.expert/explorer/testnet/tx";

async function horizonFetch(path) {
  var res = await fetch(HORIZON_URL + path, { headers: { Accept: "application/json" } });
  if (!res.ok) {
    var err = new Error("Horizon " + res.status);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function ensureStellarBase() {
  if (window.StellarBase) return window.StellarBase;
  return new Promise(function (resolve, reject) {
    var s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/stellar-base/11.0.1/stellar-base.min.js";
    s.onload = function () { resolve(window.StellarBase); };
    s.onerror = function () { reject(new Error("Failed to load stellar-base")); };
    document.head.appendChild(s);
  });
}

async function buildPaymentXdr(senderAddress, receiverAddress, amount, memo) {
  var SB = await ensureStellarBase();
  var account = await horizonFetch("/accounts/" + senderAddress);
  var txAcc = new SB.Account(senderAddress, account.sequence);

  var builder = new SB.TransactionBuilder(txAcc, {
    fee: "100",
    networkPassphrase: NETWORK_PASSPHRASE,
  }).addOperation(
    SB.Operation.payment({
      destination: receiverAddress.trim(),
      asset: SB.Asset.native(),
      amount: parseFloat(amount).toFixed(7),
    })
  ).setTimeout(180);

  if (memo && memo.trim()) {
    builder = builder.addMemo(SB.Memo.text(memo.trim()));
  }
  return builder.build().toEnvelope().toXDR("base64");
}

async function submitSignedXdr(signedXdr) {
  var res = await fetch(HORIZON_URL + "/transactions", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "tx=" + encodeURIComponent(signedXdr),
  });
  var json = await res.json();
  if (!res.ok) {
    var rc = json && json.extras && json.extras.result_codes;
    var msg = rc
      ? [rc.transaction].concat(rc.operations || []).filter(Boolean).join(" / ")
      : (json && json.title) || "Submission failed";
    throw new Error(msg);
  }
  return json;
}

async function fetchXlmPrice() {
  try {
    var r = await fetch("https://api.coinbase.com/v2/prices/XLM-USD/spot");
    var json = await r.json();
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
  var cls = s.type === "loading" ? "ld" : s.type === "success" ? "ok" : "er";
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
  var ref = useRef(null);
  useEffect(function () {
    var c = ref.current;
    var ctx = c.getContext("2d");
    var animId, blobs, W, H;

    function hexA(h, a) {
      var r = parseInt(h.slice(1, 3), 16);
      var g = parseInt(h.slice(3, 5), 16);
      var b = parseInt(h.slice(5, 7), 16);
      return "rgba(" + r + "," + g + "," + b + "," + a + ")";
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
      for (var i = 0; i < blobs.length; i++) {
        var b = blobs[i];
        var g = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, b.r);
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

    init();
    draw();
    window.addEventListener("resize", init);
    return function () {
      cancelAnimationFrame(animId);
      window.removeEventListener("resize", init);
    };
  }, []);

  return <canvas ref={ref} id="aurora" />;
}

// ─── Stars ────────────────────────────────────────────────────────────────────

function Stars() {
  var stars = [];
  for (var i = 0; i < 80; i++) {
    stars.push({
      id: i,
      sz: Math.random() * 2 + .5,
      l: Math.random() * 100,
      t: Math.random() * 100,
      d: 2 + Math.random() * 4,
      dl: Math.random() * 5,
      lo: .05 + Math.random() * .1,
      hi: .4 + Math.random() * .5,
    });
  }
  return (
    <div style={{ position: "fixed", inset: 0, zIndex: 0, pointerEvents: "none" }}>
      {stars.map(function (s) {
        return (
          <div
            key={s.id}
            className="star"
            style={{
              width: s.sz,
              height: s.sz,
              left: s.l + "%",
              top: s.t + "%",
              "--d": s.d + "s",
              "--dl": s.dl + "s",
              "--lo": s.lo,
              "--hi": s.hi,
            }}
          />
        );
      })}
    </div>
  );
}

// ─── DisconnectedView ─────────────────────────────────────────────────────────

function DisconnectedView() {
  var ctx = useFreighter();
  var connect = ctx.connect;
  var status = ctx.status;
  var error = ctx.error;
  var loading = status === "connecting";

  return (
    <div className="card">
      <div className="ey">STELLAR TESTNET</div>
      <h1 className="ttl">Send <span className="xlm">XLM</span></h1>
      <p className="sub">Fast, borderless payments on the Stellar network. No middlemen, no borders.</p>
      <div className="dw"><span className="dm">◈</span></div>
      <p className="hint">
        Connect your Freighter wallet to view your live balance and send XLM to anyone on the Stellar network.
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
              ? "Freighter extension not detected."
              : error,
          }} />
          {error === "FREIGHTER_NOT_FOUND" && (
            <p className="ih">
              1. Install Freighter from{" "}
              <a href="https://www.freighter.app/" target="_blank" rel="noreferrer">freighter.app →</a>
              <br />
              2. Create / import a wallet inside Freighter
              <br />
              3. Set network to <b>Testnet</b> in Freighter settings
              <br />
              4. <b>Refresh this page</b> and try again
            </p>
          )}
        </>
      )}
    </div>
  );
}

// ─── BalanceCard ──────────────────────────────────────────────────────────────

function BalanceCard({ refreshKey }) {
  var ctx = useFreighter();
  var address = ctx.address;
  var network = ctx.network;
  var disconnect = ctx.disconnect;

  var balanceState = useState(null);
  var balance = balanceState[0];
  var setBalance = balanceState[1];

  var usdState = useState("Loading price…");
  var usdLine = usdState[0];
  var setUsdLine = usdState[1];

  var seqState = useState("—");
  var sequence = seqState[0];
  var setSequence = seqState[1];

  var loadingState = useState(true);
  var loading = loadingState[0];
  var setLoading = loadingState[1];

  useEffect(function () {
    if (!address) return;
    setLoading(true);
    horizonFetch("/accounts/" + address)
      .then(function (acc) {
        var xlm = null;
        for (var i = 0; i < acc.balances.length; i++) {
          if (acc.balances[i].asset_type === "native") { xlm = acc.balances[i]; break; }
        }
        var bal = xlm
          ? parseFloat(xlm.balance).toLocaleString(undefined, { minimumFractionDigits: 4, maximumFractionDigits: 4 })
          : "0.0000";
        setBalance(bal);
        setSequence(String(acc.sequence).slice(-6) + "…");
        return bal;
      })
      .then(function (bal) {
        return fetchXlmPrice().then(function (price) {
          if (price) {
            var num = parseFloat(bal.replace(/,/g, ""));
            setUsdLine("≈ $" + (num * price).toFixed(2) + " USD  ·  1 XLM = $" + price.toFixed(4));
          } else {
            setUsdLine("Price unavailable");
          }
        });
      })
      .catch(function (err) {
        if (err.status === 404) { setBalance("0.0000"); setSequence("New"); setUsdLine(""); }
        else setBalance("Error");
      })
      .finally(function () { setLoading(false); });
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
          <div className="chip">
            <span className="clbl">NETWORK</span>
            <span className="cval">{network || "Testnet"}</span>
          </div>
          <div className="chip">
            <span className="clbl">STATUS</span>
            <span className="cval"><span className="cdot" />Active</span>
          </div>
          <div className="chip">
            <span className="clbl">SEQUENCE</span>
            <span className="cval">{sequence}</span>
          </div>
        </div>
      </div>
      <button className="dc" onClick={disconnect}>✕ Disconnect</button>
    </div>
  );
}

// ─── PaymentForm ──────────────────────────────────────────────────────────────

function PaymentForm({ onSuccess }) {
  var ctx = useFreighter();
  var address = ctx.address;
  var signTransaction = ctx.signTransaction;

  var receiverState = useState("");
  var receiver = receiverState[0];
  var setReceiver = receiverState[1];

  var amountState = useState("");
  var amount = amountState[0];
  var setAmount = amountState[1];

  var memoState = useState("");
  var memo = memoState[0];
  var setMemo = memoState[1];

  var errorsState = useState({});
  var errors = errorsState[0];
  var setErrors = errorsState[1];

  var sendingState = useState(false);
  var sending = sendingState[0];
  var setSending = sendingState[1];

  var statusState = useState(null);
  var txStatus = statusState[0];
  var setTxStatus = statusState[1];

  function validate() {
    var e = {};
    if (!receiver.trim()) {
      e.receiver = true; e.rm = "Receiver address is required.";
    } else if (!isValidStellarKey(receiver)) {
      e.receiver = true; e.rm = "Invalid Stellar address.";
    }
    if (receiver.trim() === address) {
      e.receiver = true; e.rm = "Cannot send to your own address.";
    }
    if (!amount || parseFloat(amount) <= 0) {
      e.amount = true;
    }
    return e;
  }

  async function handleSend() {
    var e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) {
      setTxStatus({
        type: "error", title: "Validation failed",
        sub: [e.rm, e.amount ? "Enter a valid amount." : ""].filter(Boolean).join(" "),
      });
      return;
    }

    setSending(true);
    var amt = parseFloat(amount).toFixed(7);

    try {
      setTxStatus({ type: "loading", title: "Building transaction…", sub: "Preparing Stellar XDR envelope" });
      var xdr = await buildPaymentXdr(address, receiver, amt, memo);

      setTxStatus({ type: "loading", title: "Awaiting signature…", sub: "Approve the transaction in your Freighter extension" });
      var signedXdr = await signTransaction(xdr, { networkPassphrase: NETWORK_PASSPHRASE });

      setTxStatus({ type: "loading", title: "Broadcasting…", sub: "Submitting to Stellar Testnet via Horizon" });
      var result = await submitSignedXdr(signedXdr);

      setTxStatus({ type: "success", title: amt + " XLM sent!", hash: result.hash });
      setReceiver("");
      setAmount("");
      setMemo("");
      if (onSuccess) setTimeout(onSuccess, 2500);
    } catch (err) {
      var msg = err && err.message ? err.message : String(err);
      setTxStatus({
        type: "error", title: "Transaction failed",
        sub: /declined|rejected|cancelled/i.test(msg)
          ? "You declined to sign in Freighter."
          : msg,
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
          onChange={function (e) { setReceiver(e.target.value); setErrors(function (p) { return Object.assign({}, p, { receiver: false }); }); }}
          placeholder="GXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX"
        />
      </div>
      <div className="field">
        <label className="lbl">AMOUNT (XLM)</label>
        <input
          className={"inp" + (errors.amount ? " err" : "")}
          type="number"
          min="0.0000001"
          step="any"
          value={amount}
          onChange={function (e) { setAmount(e.target.value); setErrors(function (p) { return Object.assign({}, p, { amount: false }); }); }}
          placeholder="0.0000000"
        />
      </div>
      <div className="field" style={{ marginBottom: 0 }}>
        <label className="lbl">MEMO (OPTIONAL)</label>
        <input
          className="inp"
          value={memo}
          onChange={function (e) { setMemo(e.target.value); }}
          placeholder="Payment note…"
          maxLength={28}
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
  var rkState = useState(0);
  var refreshKey = rkState[0];
  var setRefreshKey = rkState[1];

  return (
    <>
      <BalanceCard refreshKey={refreshKey} />
      <PaymentForm onSuccess={function () { setRefreshKey(function (k) { return k + 1; }); }} />
      <p className="fc">
        Need testnet XLM?{" "}
        <a href="https://laboratory.stellar.org/#account-creator?network=test" target="_blank" rel="noreferrer">
          Stellar Friendbot →
        </a>
      </p>
    </>
  );
}

// ─── AppInner (uses context — must be inside FreighterProvider) ───────────────

function AppInner() {
  var ctx = useFreighter();
  var address = ctx.address;
  var status = ctx.status;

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

// ─── Root export — FreighterProvider wraps AppInner ───────────────────────────

export default function StellarDapp() {
  return (
    <FreighterProvider>
      <AppInner />
    </FreighterProvider>
  );
}