import { readJson, writeJson, nowIso, clamp, round } from './util.mjs'

const PATH = 'data/source-weights.json'

export async function loadWeights(path = PATH) {
  return (await readJson(path, { sources: {}, updated_at: null })) || { sources: {}, updated_at: null }
}

export async function saveWeights(w, path = PATH) {
  w.updated_at = nowIso()
  await writeJson(path, w)
  return w
}

export function weightOf(weights, sourceId) {
  return weights.sources?.[sourceId]?.weight ?? 1
}

/**
 * Learning rule. A closed trade is scored on its return *relative to the
 * benchmark* (so a source is not punished for a red market day), squashed to
 * [-1, 1], and folded into an exponential moving average per source. The
 * source's weight is then 1 + 0.45 * ewma, floored by the pilot's floor:
 * a source that keeps leading the pilot wrong counts for less over time.
 */
export async function recordOutcome({ sourceId, sourceName, pnlPct, benchmarkPct = 0, tradeId, floor = 0.35, path = PATH }) {
  const w = await loadWeights(path)
  const prev = w.sources[sourceId] || { weight: 1, ewma: 0, trades: 0, wins: 0, pnl_sum: 0, excess_sum: 0 }
  const excess = pnlPct - benchmarkPct
  const signal = clamp(excess / 0.03, -1, 1)
  const ewma = 0.7 * (prev.ewma || 0) + 0.3 * signal
  const weight = clamp(1 + 0.45 * ewma, floor, 1.35)
  w.sources[sourceId] = {
    name: sourceName || prev.name,
    weight: round(weight, 3),
    ewma: round(ewma, 4),
    trades: (prev.trades || 0) + 1,
    wins: (prev.wins || 0) + (pnlPct > 0 ? 1 : 0),
    pnl_sum: round((prev.pnl_sum || 0) + pnlPct, 5),
    excess_sum: round((prev.excess_sum || 0) + excess, 5),
    last_trade: tradeId || null,
    updated_at: nowIso(),
  }
  await saveWeights(w, path)
  return w.sources[sourceId]
}

export function scorecard(weights, sources) {
  return sources
    .map((s) => {
      const row = weights.sources?.[s.id] || {}
      return {
        id: s.id,
        name: s.name,
        category: s.category,
        trust_prior: s.trust_prior,
        weight: row.weight ?? 1,
        trades: row.trades || 0,
        wins: row.wins || 0,
        avg_excess: row.trades ? round((row.excess_sum || 0) / row.trades, 4) : null,
        status: (row.weight ?? 1) < 0.9 ? 'down-weighted' : (row.weight ?? 1) > 1.05 ? 'up-weighted' : 'neutral',
      }
    })
    .sort((a, b) => b.weight - a.weight)
}
