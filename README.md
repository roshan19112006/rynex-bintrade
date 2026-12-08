# Rynex BinTrade

Binary options trading terminal supporting **OTC** and **Live** markets with Quotex-style candlesticks, horizontal Support/Resistance range detection, and a self-learning neural network signal engine.

## Features
- **OTC & Live Market Engines:** 12 assets across Forex, Crypto, and Commodities with dedicated OTC mean-reversion and Live trend-momentum dynamics.
- **Quotex-Style Charting:** Smooth animated candlesticks (`#0faf59` / `#ff444f`), live candle countdown timer, expiration vertical flag line, Support/Resistance levels, EMA 9/21, Bollinger Bands, and Sentiment Bar.
- **ML + Support/Resistance Strategy:** Two-layer MLP neural networks (`otc` and `live`) trained on Support/Resistance floors/ceilings, range bounces, clean directional breakouts, and choppy/indecisive bar filtering.
- **Continuous Online Self-Learning:** Evaluates matured 30s (OTC) and 60s (LIVE) outcomes in real time, runs clipped-gradient Adam experience-replay updates, and persists learned state to `shared/liveModelState.json`.
- **Demo & Live Account Simulation:** Interactive binary `BUY` (Higher/Call) and `SELL` (Lower/Put) execution, active strike lines, trade history, and signal accuracy log.

## Requirements
- Node.js 20+ (verified on Node v24.19.0, zero external npm dependencies)

## Quick Start
```bash
npm start
# Open http://127.0.0.1:4173
```

## Train Baseline ML Models
```bash
npm run train
```

## Run Tests
```bash
npm test
```

## Deploy to Vercel
- Included [`vercel.json`](./vercel.json) (`buildCommand: "node scripts/buildVercel.js"`, `outputDirectory: "public"`) and serverless endpoints under `api/`.
- On Vercel, the frontend automatically switches to `VERCEL LIVE ENGINE` mode using `MarketEngine`, `TradeAccountManager`, and `SelfLearningManager` persisted in browser `localStorage`.
- Import `roshan19112006/rynex-bintrade` on [vercel.com/new](https://vercel.com/new) and click **Deploy** (zero environment variables required).

