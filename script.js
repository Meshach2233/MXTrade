const PRICE_CACHE_DURATION_MS = 60_000; // 1 minute
const CRYPTO_TRACK_UPDATE_MS = 60_000; // update displayed prices every minute
let cachedPrices = null;
let cachedAt = 0;
let priceTickerInterval = null;
let cryptoTrackInterval = null;
let conversionDebounceTimer = null;

function formatUsd(value) {
  return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function formatBtc(value) {
  return `${value.toLocaleString(undefined, { minimumFractionDigits: 8, maximumFractionDigits: 8 })} BTC`;
}

function updatePriceTimestamp() {
  const el = document.getElementById("price-updated");
  if (!el) return;

  if (!cachedAt) {
    el.textContent = "Price not loaded yet.";
    return;
  }

  const secondsAgo = Math.floor((Date.now() - cachedAt) / 1000);
  if (secondsAgo < 5) {
    el.textContent = "Price updated just now.";
  } else if (secondsAgo < 60) {
    el.textContent = `Price updated ${secondsAgo}s ago.`;
  } else {
    const minutes = Math.floor(secondsAgo / 60);
    el.textContent = `Price updated ${minutes}m ago.`;
  }
}

let lastFetchFailedAt = 0;
let lastFetchStatus = null;

async function fetchPrices(coinIds) {
  const now = Date.now();
  const rateLimited = now - lastFetchFailedAt < 60_000;
  if (rateLimited) {
    throw new Error(`Rate limited: retry in ${Math.ceil((60_000 - (now - lastFetchFailedAt)) / 1000)}s`);
  }

  if (cachedPrices && now - cachedAt < PRICE_CACHE_DURATION_MS) {
    return cachedPrices;
  }

  const ids = Array.from(new Set(coinIds)).join(",");

  let resp;
  try {
    resp = await fetch(
      `https://api.coingecko.com/api/v3/simple/price?ids=${encodeURIComponent(ids)}&vs_currencies=usd`
    );
  } catch (err) {
    lastFetchFailedAt = Date.now();
    lastFetchStatus = "network";
    throw new Error("Network error when fetching prices. Ensure you are running via http(s) and not file://");
  }

  if (!resp.ok) {
    lastFetchFailedAt = Date.now();
    lastFetchStatus = resp.status;
    if (resp.status === 429) {
      throw new Error("Too many requests (429). Slowing down refresh.");
    }
    throw new Error(`Failed to fetch prices (status: ${resp.status})`);
  }

  const data = await resp.json();
  cachedPrices = data;
  cachedAt = now;
  lastFetchStatus = resp.status;
  updatePriceTimestamp();
  return data;
}

async function fetchBtcPriceUsd() {
  const prices = await fetchPrices(["bitcoin"]);
  return Number(prices.bitcoin.usd);
}

function setStatus(message, isError = false) {
  const statusEl = document.getElementById("convert-status");
  statusEl.textContent = message;
  statusEl.style.color = isError ? "#d32f2f" : "#0f5132";
}

function clearConversionOutputs() {
  document.getElementById("usd-value").textContent = "$0 USD";
  document.getElementById("btc-value").textContent = "0 BTC";
}

async function convert({ from }) {
  const usdInput = document.getElementById("usd-amount");
  const btcInput = document.getElementById("btc-amount");
  const usdValue = Number(usdInput.value);
  const btcValue = Number(btcInput.value);

  const hasUsd = !Number.isNaN(usdValue) && usdValue > 0;
  const hasBtc = !Number.isNaN(btcValue) && btcValue > 0;

  if (from === "auto") {
    if (hasUsd) from = "usd";
    else if (hasBtc) from = "btc";
  }

  if (from === "usd" && !hasUsd) {
    setStatus("Enter a USD amount to convert.", true);
    clearConversionOutputs();
    return;
  }

  if (from === "btc" && !hasBtc) {
    setStatus("Enter a BTC amount to convert.", true);
    clearConversionOutputs();
    return;
  }

  setStatus("Updating price...");
  try {
    const prices = await fetchPrices(["bitcoin"]);
    const priceUsd = Number(prices.bitcoin.usd);

    if (from === "usd") {
      const btcAmount = usdValue / priceUsd;
      document.getElementById("btc-value").textContent = formatBtc(btcAmount);
      btcInput.value = btcAmount.toFixed(8);
      document.getElementById("usd-value").textContent = `${formatUsd(usdValue)} USD`;
    } else {
      const usdAmount = btcValue * priceUsd;
      document.getElementById("usd-value").textContent = `${formatUsd(usdAmount)} USD`;
      usdInput.value = usdAmount.toFixed(2);
      document.getElementById("btc-value").textContent = formatBtc(btcValue);
    }

    setStatus(`1 BTC ≈ ${formatUsd(priceUsd)} (updated just now)`);
  } catch (err) {
    console.error(err);
    setStatus("Unable to get current BTC price. Please try again.", true);
  }
}

function debounceConvert(mode) {
  clearTimeout(conversionDebounceTimer);
  conversionDebounceTimer = setTimeout(() => convert({ from: mode }), 300);
}

function updateTrackPrices() {
  const cards = document.querySelectorAll(".crypto-card[data-id]");
  if (!cards.length) return;

  const ids = Array.from(cards)
    .map((card) => card.dataset.id)
    .filter(Boolean);

  fetchPrices(ids)
    .then((prices) => {
      cards.forEach((card) => {
        const id = card.dataset.id;
        const priceEl = card.querySelector(".price");
        const price = prices?.[id]?.usd;
        if (priceEl) {
          priceEl.textContent = price ? formatUsd(Number(price)) : "--";
        }
      });
    })
    .catch((err) => {
      console.error("Failed to update crypto track prices", err);
    });
}

let walletProvider = null;
let walletSigner = null;
let connectedAddress = null;

const NETWORK_NAMES = {
  1: "Ethereum Mainnet",
  5: "Goerli",
  11155111: "Sepolia",
  137: "Polygon",
  10: "Optimism",
  420: "Optimism Goerli",
  56: "Binance Smart Chain",
};

function shortenAddress(address) {
  if (!address) return "";
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

function formatEth(value) {
  return `${Number(value).toFixed(4)} ETH`;
}

function setWalletInfo(text) {
  const el = document.getElementById("wallet-info");
  if (!el) return;
  el.textContent = text;
}

function resetWalletState() {
  walletProvider = null;
  walletSigner = null;
  connectedAddress = null;
  const connectBtn = document.getElementById("connect-wallet-btn");
  connectBtn.textContent = "Connect MetaMask";
  connectBtn.classList.remove("connected");
  setWalletInfo("");
}

async function connectWallet() {
  const connectBtn = document.getElementById("connect-wallet-btn");

  if (!window.ethereum) {
    connectBtn.textContent = "Install MetaMask";
    connectBtn.disabled = false;
    connectBtn.onclick = () => window.open("https://metamask.io/download/", "_blank");
    setWalletInfo("MetaMask not detected.");
    return;
  }

  // Make sure the button is enabled when MetaMask is available.
  connectBtn.disabled = false;

  if (!window.ethereum.isMetaMask) {
    connectBtn.textContent = "Connect Wallet";
    setWalletInfo("Please use MetaMask.");
    return;
  }

  // Reset handler if it was set to open a link.
  connectBtn.onclick = null;

  if (connectedAddress) {
    resetWalletState();
    return;
  }

  try {
    walletProvider = new ethers.BrowserProvider(window.ethereum);
    connectBtn.textContent = "Connecting...";

    const accounts = await walletProvider.send("eth_requestAccounts", []);
    if (!accounts || !accounts.length) {
      connectBtn.textContent = "Connect MetaMask";
      setWalletInfo("No accounts found.");
      return;
    }

    connectedAddress = accounts[0];
    walletSigner = await walletProvider.getSigner();

    const [network, balance] = await Promise.all([
      walletProvider.getNetwork(),
      walletSigner.getBalance(),
    ]);

    connectBtn.textContent = "Disconnect";
    connectBtn.classList.add("connected");

    const networkName = NETWORK_NAMES[network.chainId] || `Chain ${network.chainId}`;
    setWalletInfo(`${shortenAddress(connectedAddress)} • ${networkName} • ${formatEth(ethers.formatEther(balance))}`);
  } catch (err) {
    console.error("Wallet connect failed", err);
    setWalletInfo("Connection failed. Check MetaMask.");
    resetWalletState();
  }
}

function initConverter() {
  const usdInput = document.getElementById("usd-amount");
  const btcInput = document.getElementById("btc-amount");
  const convertBtn = document.getElementById("convert-btn");
  const connectBtn = document.getElementById("connect-wallet-btn");

  usdInput.addEventListener("input", () => {
    const value = Number(usdInput.value);
    document.getElementById("usd-value").textContent =
      value > 0 ? `${formatUsd(value)} USD` : "$0 USD";
    setStatus("");
    debounceConvert("usd");
  });

  btcInput.addEventListener("input", () => {
    const value = Number(btcInput.value);
    document.getElementById("btc-value").textContent =
      value > 0 ? formatBtc(value) : "0 BTC";
    setStatus("");
    debounceConvert("btc");
  });

  convertBtn.addEventListener("click", () => convert({ from: "auto" }));
  connectBtn.addEventListener("click", connectWallet);

  if (window.ethereum && window.ethereum.on) {
    window.ethereum.on("accountsChanged", (accounts) => {
      if (!accounts || accounts.length === 0) {
        resetWalletState();
      } else {
        connectWallet();
      }
    });

    window.ethereum.on("chainChanged", () => {
      // refresh to ensure UI reflects the new network
      connectWallet();
    });
  }

  // Keep the "price updated" timestamp fresh
  priceTickerInterval = setInterval(updatePriceTimestamp, 1000);
  cryptoTrackInterval = setInterval(updateTrackPrices, CRYPTO_TRACK_UPDATE_MS);

  // Initial load
  updatePriceTimestamp();
  updateTrackPrices();
  fetchBtcPriceUsd().catch((err) => {
    console.error(err);
    setStatus("Failed to load BTC price. Try again.", true);
  });

  // If user already connected from a previous session, try to show address
  if (window.ethereum && window.ethereum.selectedAddress) {
    connectWallet();
  }
}

window.addEventListener("DOMContentLoaded", initConverter);
