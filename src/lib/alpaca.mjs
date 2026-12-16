import { fetchJson, log } from './util.mjs'

const PAPER = 'https://paper-api.alpaca.markets'

/**
 * Thin Alpaca client. Paper only: every call goes through assertPaper(), which
 * refuses to run against a live host. There is no code path in this repo that
 * can place a real-money order.
 */
export class Alpaca {
  constructor({ keyId, secret, baseUrl = PAPER, dataUrl = 'https://data.alpaca.markets' } = {}) {
    this.keyId = keyId || process.env.ALPACA_API_KEY_ID
    this.secret = secret || process.env.ALPACA_API_SECRET_KEY
    this.baseUrl = (baseUrl || process.env.ALPACA_BASE_URL || PAPER).replace(/\/$/, '')
    this.dataUrl = (dataUrl || process.env.ALPACA_DATA_URL || 'https://data.alpaca.markets').replace(/\/$/, '')
    this.ready = Boolean(this.keyId && this.secret)
    if (this.ready) this.assertPaper()
  }

  assertPaper() {
    const host = new URL(this.baseUrl).host
    if (host !== 'paper-api.alpaca.markets') {
      throw new Error(`refusing to run: ALPACA_BASE_URL host is "${host}", this pilot is paper-only`)
    }
  }

  // Instinct's agent owns the account until the close on 18 Dec: this repo reads it and never trades it.
  assertCanOrder() {
    if (process.env.ANCHORLINE_ALLOW_ORDERS !== '1') throw new Error('order placement is switched off in this repo (the account is traded by Instinct); set ANCHORLINE_ALLOW_ORDERS=1 to override')
  }

  headers() {
    if (!this.ready) throw new Error('Alpaca keys are not set (ALPACA_API_KEY_ID / ALPACA_API_SECRET_KEY)')
    return { 'APCA-API-KEY-ID': this.keyId, 'APCA-API-SECRET-KEY': this.secret, accept: 'application/json' }
  }

  async call(path, { method = 'GET', body, data = false } = {}) {
    const base = data ? this.dataUrl : this.baseUrl
    const txt = await fetchJson(`${base}${path}`, {
      method,
      headers: { ...this.headers(), 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      retries: 1,
    })
    return txt
  }

  async account() { return this.call('/v2/account') }
  async clock() { return this.call('/v2/clock') }
  async calendar(start, end) { return this.call(`/v2/calendar?start=${start}&end=${end}`) }
  async positions() { return this.call('/v2/positions') }
  async orders(params = 'status=all&limit=100&direction=desc') { return this.call(`/v2/orders?${params}`) }
  async order(id) { return this.call(`/v2/orders/${id}`) }

  async snapshots(symbols) {
    const list = symbols.join(',')
    return this.call(`/v2/stocks/snapshots?symbols=${encodeURIComponent(list)}&feed=iex`, { data: true })
  }

  async dailyBars(symbols, lookbackDays = 30) {
    const start = new Date(Date.now() - lookbackDays * 864e5).toISOString().slice(0, 10)
    const out = {}
    for (const chunk of chunked(symbols, 40)) {
      const q = `/v2/stocks/bars?symbols=${encodeURIComponent(chunk.join(','))}&timeframe=1Day&start=${start}&limit=1000&feed=iex&adjustment=split`
      const res = await this.call(q, { data: true })
      for (const [sym, bars] of Object.entries(res.bars || {})) out[sym] = bars
    }
    return out
  }

  // read-only market data: daily bars for one symbol (used for the S&P 500 benchmark)
  async bars(symbol, start, end) {
    const res = await this.call(`/v2/stocks/${encodeURIComponent(symbol)}/bars?timeframe=1Day&start=${start}&end=${end}&adjustment=all&feed=iex&limit=30`, { data: true })
    return res.bars || []
  }

  async submitOrder({ symbol, qty, side, type = 'market', timeInForce = 'day', clientOrderId, limitPrice }) {
    this.assertPaper()
    this.assertCanOrder()
    const body = {
      symbol,
      qty: String(qty),
      side,
      type,
      time_in_force: timeInForce,
      client_order_id: clientOrderId,
    }
    if (type === 'limit' && limitPrice) body.limit_price = String(limitPrice)
    const res = await this.call('/v2/orders', { method: 'POST', body })
    log('alpaca', `order ${side} ${qty} ${symbol}`, { id: res.id, status: res.status })
    return res
  }

  async closePosition(symbol, { qty, clientOrderId } = {}) {
    this.assertPaper()
    this.assertCanOrder()
    const body = { qty: qty ? String(qty) : undefined, time_in_force: 'day', client_order_id: clientOrderId }
    return this.call(`/v2/positions/${encodeURIComponent(symbol)}`, { method: 'DELETE', body })
  }
}

function chunked(arr, n) {
  const out = []
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n))
  return out
}

export function alpacaFromEnv() {
  return new Alpaca({})
}
