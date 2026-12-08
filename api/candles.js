import { MarketEngine } from '../shared/marketEngine.js';

export default function handler(req, res) {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const assetId = urlObj.searchParams.get('assetId') || 'EURUSD-OTC';
  const tf = Math.max(5, Number(urlObj.searchParams.get('tf')) || 15);

  const engine = new MarketEngine();
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    JSON.stringify({
      assetId,
      tf,
      candles: engine.getCandles(assetId, tf),
      signal: engine.getSignal(assetId, tf)
    })
  );
}
