import { fetchLiveMarketSnapshot } from '../shared/liveFeed.js';

export default async function handler(req, res) {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const includeHistory = urlObj.searchParams.get('history') === '1';

  try {
    const snapshot = await fetchLiveMarketSnapshot({ includeHistory, timeoutMs: 5000 });
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(snapshot));
  } catch (err) {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ ok: false, error: err.message, assets: {} }));
  }
}
