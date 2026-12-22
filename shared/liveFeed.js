/**
 * Rynex BinTrade — Real Live Market Data Feed (Crypto, Forex & Gold)
 * Fetches real historical 1m OHLC candles and real-time spot/FX quotes
 * from Binance Vision, Coinbase Exchange, and Yahoo Finance (zero API key required).
 */

export const LIVE_FEED_CONFIG = {
  'BTCUSD-LIVE': {
    kind: 'crypto',
    binanceSymbol: 'BTCUSDT',
    coinbaseProduct: 'BTC-USD',
    yahooSymbol: 'BTC-USD',
    sourceLabel: 'BINANCE'
  },
  'ETHUSD-LIVE': {
    kind: 'crypto',
    binanceSymbol: 'ETHUSDT',
    coinbaseProduct: 'ETH-USD',
    yahooSymbol: 'ETH-USD',
    sourceLabel: 'BINANCE'
  },
  'EURUSD-LIVE': {
    kind: 'yahoo',
    yahooSymbol: 'EURUSD=X',
    sourceLabel: 'YAHOO FX'
  },
  'GBPUSD-LIVE': {
    kind: 'yahoo',
    yahooSymbol: 'GBPUSD=X',
    sourceLabel: 'YAHOO FX'
  },
  'USDJPY-LIVE': {
    kind: 'yahoo',
    yahooSymbol: 'USDJPY=X',
    sourceLabel: 'YAHOO FX'
  },
  'XAUUSD-LIVE': {
    kind: 'yahoo',
    yahooSymbol: 'GC=F',
    sourceLabel: 'COMEX GOLD'
  }
};

async function fetchJson(url, timeoutMs = 4500) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Mozilla/5.0 RynexBinTrade/1.0' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} for ${url}`);
  }
  return res.json();
}

async function fetchBinanceKlines(symbol, limit = 200, timeoutMs = 4500) {
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1m&limit=${limit}`;
  const raw = await fetchJson(url, timeoutMs);
  if (!Array.isArray(raw)) return [];
  return raw
    .map((k) => ({
      time: Math.floor(Number(k[0]) / 1000),
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4])
    }))
    .filter((c) => Number.isFinite(c.close) && c.close > 0);
}

async function fetchBinanceTickers(symbols, timeoutMs = 3500) {
  const encoded = encodeURIComponent(JSON.stringify(symbols));
  const url = `https://data-api.binance.vision/api/v3/ticker/price?symbols=${encoded}`;
  const raw = await fetchJson(url, timeoutMs);
  const map = new Map();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const p = Number(item.price);
      if (item.symbol && Number.isFinite(p) && p > 0) {
        map.set(item.symbol, p);
      }
    }
  }
  return map;
}

async function fetchCoinbaseTicker(product, timeoutMs = 3500) {
  const url = `https://api.exchange.coinbase.com/products/${encodeURIComponent(product)}/ticker`;
  const raw = await fetchJson(url, timeoutMs);
  const price = Number(raw?.price);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`Invalid Coinbase price for ${product}`);
  }
  return price;
}

async function fetchYahooChart(symbol, includeHistory = false, timeoutMs = 4500) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1m&range=1d&includePrePost=true`;
  const raw = await fetchJson(url, timeoutMs);
  const result = raw?.chart?.result?.[0];
  if (!result) throw new Error(`Empty Yahoo result for ${symbol}`);

  const meta = result.meta || {};
  const timestamps = result.timestamp || [];
  const quote = result.indicators?.quote?.[0] || {};
  const validBars = [];

  for (let i = 0; i < timestamps.length; i++) {
    const o = quote.open?.[i];
    const h = quote.high?.[i];
    const l = quote.low?.[i];
    const c = quote.close?.[i];
    if (o != null && h != null && l != null && c != null && o > 0 && c > 0) {
      validBars.push({
        time: Math.floor(Number(timestamps[i]) / 60) * 60,
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c)
      });
    }
  }

  const lastBar = validBars[validBars.length - 1];
  const regPrice = Number(meta.regularMarketPrice);
  const price = Number.isFinite(regPrice) && regPrice > 0 ? regPrice : lastBar?.close;
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`Invalid price for ${symbol}`);
  }

  const prevClose = Number(meta.chartPreviousClose || meta.previousClose);
  const open24h = Number.isFinite(prevClose) && prevClose > 0 ? prevClose : validBars[0]?.open || price;

  return {
    price,
    open24h,
    marketTime: Number(meta.regularMarketTime) || lastBar?.time || Math.floor(Date.now() / 1000),
    latestBar: lastBar || null,
    candles: includeHistory ? validBars.slice(-220) : undefined
  };
}

/**
 * Fetches live real market prices (and optionally 1m historical candles)
 * for all LIVE assets in parallel. Safe against partial provider timeouts.
 */
export async function fetchLiveMarketSnapshot({ includeHistory = false, timeoutMs = 4500 } = {}) {
  const assets = {};
  const cryptoEntries = Object.entries(LIVE_FEED_CONFIG).filter(([, cfg]) => cfg.kind === 'crypto');
  const yahooEntries = Object.entries(LIVE_FEED_CONFIG).filter(([, cfg]) => cfg.kind === 'yahoo');

  const tasks = [];

  if (includeHistory) {
    for (const [assetId, cfg] of cryptoEntries) {
      tasks.push(
        (async () => {
          try {
            const candles = await fetchBinanceKlines(cfg.binanceSymbol, 220, timeoutMs);
            if (candles.length > 0) {
              const last = candles[candles.length - 1];
              assets[assetId] = {
                price: last.close,
                open24h: candles[0].open,
                marketTime: Math.floor(Date.now() / 1000),
                source: cfg.sourceLabel,
                candles
              };
              return;
            }
          } catch {
            // fallback to Yahoo Finance
          }
          try {
            const y = await fetchYahooChart(cfg.yahooSymbol, true, timeoutMs);
            assets[assetId] = {
              price: y.price,
              open24h: y.open24h,
              marketTime: y.marketTime,
              source: 'YAHOO',
              candles: y.candles
            };
          } catch {
            // ignore individual asset error
          }
        })()
      );
    }
  } else {
    tasks.push(
      (async () => {
        try {
          const map = await fetchBinanceTickers(
            cryptoEntries.map(([, cfg]) => cfg.binanceSymbol),
            timeoutMs
          );
          const nowSec = Math.floor(Date.now() / 1000);
          for (const [assetId, cfg] of cryptoEntries) {
            const price = map.get(cfg.binanceSymbol);
            if (price) {
              assets[assetId] = {
                price,
                marketTime: nowSec,
                source: cfg.sourceLabel
              };
            }
          }
        } catch {
          // fallback to Coinbase per symbol
          await Promise.all(
            cryptoEntries.map(async ([assetId, cfg]) => {
              try {
                const price = await fetchCoinbaseTicker(cfg.coinbaseProduct, timeoutMs);
                assets[assetId] = {
                  price,
                  marketTime: Math.floor(Date.now() / 1000),
                  source: 'COINBASE'
                };
              } catch {
                // ignore
              }
            })
          );
        }
      })()
    );
  }

  for (const [assetId, cfg] of yahooEntries) {
    tasks.push(
      (async () => {
        try {
          const y = await fetchYahooChart(cfg.yahooSymbol, includeHistory, timeoutMs);
          assets[assetId] = {
            price: y.price,
            open24h: y.open24h,
            marketTime: y.marketTime,
            source: cfg.sourceLabel,
            latestBar: y.latestBar,
            ...(includeHistory && y.candles ? { candles: y.candles } : {})
          };
        } catch {
          // ignore individual timeout
        }
      })()
    );
  }

  await Promise.all(tasks);

  return {
    ok: Object.keys(assets).length > 0,
    fetchedAt: Date.now(),
    assets
  };
}
