import { fetchText, fetchJson, log } from './util.mjs'

/**
 * Prices. With Alpaca keys we use Alpaca snapshots, the same feed orders fill
 * against. Without keys (rehearsal, pre-account) we read Yahoo's public chart
 * endpoint. Only the symbols the cycle actually needs are priced, so a run
 * costs a handful of requests, not five hundred.
 */
const cache = new Map()
const TTL = 60_000

export async function getQuotes(symbols, { alpaca } = {}) {
  const wanted = [...new Set(symbols)].filter(Boolean)
  const out = {}
  const missing = []
  for (const s of wanted) {
    const hit = cache.get(s)
    if (hit && Date.now() - hit.at < TTL) out[s] = hit.quote
    else missing.push(s)
  }
  if (!missing.length) return out

  let fetched = {}
  if (alpaca?.ready) {
    try {
      const snap = await alpaca.snapshots(missing)
      for (const [sym, s] of Object.entries(snap || {})) {
        const price = s.latestTrade?.p || s.minuteBar?.c || s.dailyBar?.c
        const prevClose = s.prevDailyBar?.c
        if (price) fetched[sym] = { price, prevClose: prevClose || price, source: 'alpaca-iex', at: new Date().toISOString() }
      }
    } catch (e) {
      log('prices', `alpaca snapshots failed, falling back to yahoo: ${e.message}`)
    }
  }
  const still = missing.filter((s) => !fetched[s])
  if (still.length) Object.assign(fetched, await yahooQuotes(still))

  for (const [s, q] of Object.entries(fetched)) cache.set(s, { at: Date.now(), quote: q })
  return { ...out, ...fetched }
}

export async function yahooQuotes(symbols, { concurrency = 6, timeoutMs = 8000 } = {}) {
  const out = {}
  const queue = [...symbols]
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const sym = queue.shift()
      const ysym = sym.replace('.', '-')
      try {
        const data = await fetchJson(
          `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(ysym)}?range=5d&interval=1d`,
          { timeoutMs, retries: 1, headers: { 'user-agent': 'Mozilla/5.0 (Anchorline pilot)' } },
        )
        const meta = data?.chart?.result?.[0]?.meta
        const price = meta?.regularMarketPrice
        const prevClose = meta?.chartPreviousClose || meta?.previousClose || price
        if (Number.isFinite(price) && price > 0) out[sym] = { price, prevClose, source: 'yahoo-chart', at: new Date().toISOString() }
      } catch (e) {
        log('prices', `no quote for ${sym}: ${e.message}`)
      }
    }
  })
  await Promise.all(workers)
  return out
}

export async function lastClose(symbol) {
  const q = await getQuotes([symbol])
  return q[symbol]?.price ?? null
}
