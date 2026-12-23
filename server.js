import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MarketEngine, TradeAccountManager } from './shared/marketEngine.js';
import { SelfLearningManager } from './shared/selfLearner.js';
import { fetchLiveMarketSnapshot } from './shared/liveFeed.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function parseBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 1024 * 64) {
        reject(new Error('Payload too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

const PUBLIC_DIR = fs.existsSync(path.resolve(__dirname, 'public'))
  ? path.resolve(__dirname, 'public')
  : path.resolve(process.cwd(), 'public');
const SHARED_DIR = fs.existsSync(path.resolve(__dirname, 'shared'))
  ? path.resolve(__dirname, 'shared')
  : path.resolve(process.cwd(), 'shared');

function safeStaticPath(urlPath) {
  const clean = urlPath.split('?')[0];
  if (clean.startsWith('/shared/')) {
    const rel = clean.slice('/shared/'.length);
    const resolved = path.resolve(SHARED_DIR, rel);
    if (!resolved.startsWith(SHARED_DIR)) return null;
    return resolved;
  }

  const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, rel);
  if (!resolved.startsWith(PUBLIC_DIR)) return null;
  return resolved;
}

const liveCache = {
  tickerData: null,
  tickerAt: 0,
  historyData: null,
  historyAt: 0
};

async function getCachedLiveMarket(includeHistory) {
  const now = Date.now();
  if (includeHistory && liveCache.historyData && now - liveCache.historyAt < 15000) {
    return liveCache.historyData;
  }
  if (!includeHistory && liveCache.tickerData && now - liveCache.tickerAt < 1000) {
    return liveCache.tickerData;
  }
  const snap = await fetchLiveMarketSnapshot({ includeHistory, timeoutMs: 5000 });
  if (snap.ok) {
    if (includeHistory) {
      liveCache.historyData = snap;
      liveCache.historyAt = now;
    } else {
      liveCache.tickerData = snap;
      liveCache.tickerAt = now;
    }
  }
  return snap;
}

function createRequestHandler({
  engine,
  account,
  selfLearner,
  broadcast = () => {},
  sseClients = null,
  mode = 'node'
}) {
  return async (req, res) => {
    const urlObj = new URL(req.url || '/', 'http://localhost');
    const pathname = urlObj.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, brand: 'Rynex BinTrade', mode });
    }

    if (req.method === 'GET' && pathname === '/api/live-market') {
      const includeHistory = urlObj.searchParams.get('history') === '1';
      try {
        const snapshot = await getCachedLiveMarket(includeHistory);
        return sendJson(res, 200, snapshot);
      } catch (err) {
        return sendJson(res, 200, { ok: false, error: err.message, assets: {} });
      }
    }

    if (req.method === 'GET' && pathname === '/api/bootstrap') {
      const assetId = urlObj.searchParams.get('assetId') || 'BTCUSD-LIVE';
      const tf = Math.max(5, Number(urlObj.searchParams.get('tf')) || 60);
      const markets = engine.getAllSnapshots(null);
      const candles = engine.getCandles(assetId, tf);
      const signal = engine.getSignal(assetId, tf);
      return sendJson(res, 200, {
        markets,
        assetId,
        tf,
        candles,
        signal,
        account: account.getState(),
        mlStats: selfLearner.getStats()
      });
    }

    if (req.method === 'GET' && pathname === '/api/ml/stats') {
      return sendJson(res, 200, selfLearner.getStats());
    }

    if (req.method === 'POST' && pathname === '/api/ml/reset') {
      selfLearner.resetToBaseline();
      return sendJson(res, 200, { ok: true, mlStats: selfLearner.getStats() });
    }

    if (req.method === 'GET' && pathname === '/api/candles') {
      const assetId = urlObj.searchParams.get('assetId') || 'EURUSD-OTC';
      const tf = Math.max(5, Number(urlObj.searchParams.get('tf')) || 15);
      const candles = engine.getCandles(assetId, tf);
      const signal = engine.getSignal(assetId, tf);
      return sendJson(res, 200, { assetId, tf, candles, signal });
    }

    if (req.method === 'POST' && pathname === '/api/trade') {
      try {
        const body = await parseBody(req);
        const trade = account.placeTrade(body);
        broadcast('account', account.getState());
        return sendJson(res, 201, { trade, account: account.getState() });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'POST' && pathname === '/api/demo/topup') {
      const balance = account.topUpDemo(10000);
      broadcast('account', account.getState());
      return sendJson(res, 200, { balance, account: account.getState() });
    }

    if (req.method === 'POST' && pathname === '/api/external-tick') {
      try {
        const body = await parseBody(req);
        const snapshot = engine.injectExternalPrice(body.assetId, Number(body.price));
        if (!snapshot) return sendJson(res, 400, { error: 'Invalid assetId or price' });
        return sendJson(res, 200, { snapshot });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }

    if (req.method === 'GET' && pathname === '/api/stream' && sseClients) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ now: Date.now() })}\n\n`);
      sseClients.add(res);
      const cleanup = () => sseClients.delete(res);
      req.on('close', cleanup);
      res.on('close', cleanup);
      res.on('error', cleanup);
      return;
    }

    const filePath = safeStaticPath(pathname);
    if (!filePath) {
      res.writeHead(403);
      return res.end('Forbidden');
    }

    try {
      const content = await fs.promises.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, {
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Cache-Control': 'no-store'
      });
      return res.end(content);
    } catch {
      res.writeHead(404);
      return res.end('Not found');
    }
  };
}

export function createAppServer({
  tickIntervalMs = 1000,
  persistencePath = path.join(__dirname, 'shared', 'liveModelState.json'),
  enableLiveFeed = true
} = {}) {
  const storage = persistencePath
    ? {
        load: () => (fs.existsSync(persistencePath) ? fs.readFileSync(persistencePath, 'utf8') : null),
        save: (json) => fs.writeFileSync(persistencePath, json, 'utf8')
      }
    : null;
  const selfLearner = new SelfLearningManager({ storage });
  const engine = new MarketEngine({ mlModels: selfLearner.models });
  const account = new TradeAccountManager(engine);
  const sseClients = new Set();

  const broadcast = (event, data) => {
    if (sseClients.size === 0) return;
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const res of sseClients) {
      if (res.writableEnded || res.destroyed) {
        sseClients.delete(res);
        continue;
      }
      try {
        res.write(payload);
      } catch {
        sseClients.delete(res);
      }
    }
  };

  let livePollInFlight = false;
  let liveHistoryLoaded = false;
  let livePollTimer = null;

  if (enableLiveFeed) {
    const pollLive = async (withHistory) => {
      if (livePollInFlight) return;
      livePollInFlight = true;
      try {
        const snap = await fetchLiveMarketSnapshot({ includeHistory: withHistory, timeoutMs: 5000 });
        if (snap.ok) {
          engine.syncLiveSnapshot(snap);
          if (withHistory) liveHistoryLoaded = true;
        }
      } catch {
        // non-fatal transient feed error
      } finally {
        livePollInFlight = false;
      }
    };

    pollLive(true);
    livePollTimer = setInterval(() => {
      pollLive(!liveHistoryLoaded);
    }, 2500);
  }

  const ticker = setInterval(() => {
    const now = Date.now();
    const markets = engine.stepAll(now);
    selfLearner.observeAndLearn(engine, now);
    const settled = account.settleDueTrades(now);
    broadcast('tick', {
      timestamp: now,
      markets,
      settled,
      account: account.getState(),
      mlStats: selfLearner.getStats()
    });
  }, tickIntervalMs);

  const server = http.createServer(
    createRequestHandler({
      engine,
      account,
      selfLearner,
      broadcast,
      sseClients,
      mode: 'node'
    })
  );

  server.on('close', () => {
    clearInterval(ticker);
    if (livePollTimer) clearInterval(livePollTimer);
    selfLearner.saveState();
    for (const res of sseClients) {
      res.end();
    }
    sseClients.clear();
  });

  return { server, engine, account, selfLearner };
}

let vercelHandlerInstance = null;

export default async function vercelHandler(req, res) {
  if (!vercelHandlerInstance) {
    const selfLearner = new SelfLearningManager({ storage: null });
    const engine = new MarketEngine({ mlModels: selfLearner.models });
    const account = new TradeAccountManager(engine);
    vercelHandlerInstance = createRequestHandler({
      engine,
      account,
      selfLearner,
      mode: 'vercel'
    });
  }
  return vercelHandlerInstance(req, res);
}

const isMain = !process.env.VERCEL && process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const port = Number(process.env.PORT) || 4173;
  const { server, selfLearner } = createAppServer();
  process.on('SIGINT', () => {
    selfLearner.saveState();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    selfLearner.saveState();
    process.exit(0);
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Rynex BinTrade running at http://127.0.0.1:${port}`);
  });
}
