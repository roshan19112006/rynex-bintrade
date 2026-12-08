import { MarketEngine, TradeAccountManager } from '../shared/marketEngine.js';
import { SelfLearningManager } from '../shared/selfLearner.js';

export default function handler(req, res) {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  const assetId = urlObj.searchParams.get('assetId') || 'EURUSD-OTC';
  const tf = Math.max(5, Number(urlObj.searchParams.get('tf')) || 15);

  const selfLearner = new SelfLearningManager();
  const engine = new MarketEngine({ mlModels: selfLearner.models });
  const account = new TradeAccountManager(engine);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(
    JSON.stringify({
      markets: engine.getAllSnapshots(15),
      assetId,
      tf,
      candles: engine.getCandles(assetId, tf),
      signal: engine.getSignal(assetId, tf),
      account: account.getState(),
      mlStats: selfLearner.getStats()
    })
  );
}
