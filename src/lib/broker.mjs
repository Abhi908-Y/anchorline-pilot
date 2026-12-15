import { readJson, writeJson, nowIso, round, sha } from './util.mjs'

/**
 * The dry-run broker. Same interface as the Alpaca client, but it fills at the
 * quoted price from a local portfolio file. It exists so the entire pipeline
 * (news -> decision -> order -> ledger -> report -> dashboard) can be rehearsed
 * end to end before an account exists. It can never touch real money.
 */
export class PaperBroker {
  constructor({ quotes = {}, path = 'data/dry-run/portfolio.json', startingCash = 100000 } = {}) {
    this.quotes = quotes
    this.path = path
    this.startingCash = startingCash
    this.ready = true
    this.isDryRun = true
  }

  async load() {
    const state = (await readJson(this.path)) || {
      cash: this.startingCash,
      starting_cash: this.startingCash,
      positions: {},
      orders: [],
      created_at: nowIso(),
    }
    this.state = state
    return state
  }

  async save() {
    this.state.updated_at = nowIso()
    await writeJson(this.path, this.state)
  }

  price(symbol) {
    const q = this.quotes[symbol]
    if (q) return q.price
    const pos = this.state?.positions?.[symbol]
    return pos?.last_price ?? pos?.avg_entry_price ?? 0
  }

  async account() {
    await this.load()
    const equity = this.equity()
    return {
      equity: round(equity, 2),
      cash: round(this.state.cash, 2),
      portfolio_value: round(equity, 2),
      buying_power: round(this.state.cash, 2),
      currency: 'USD',
      status: 'ACTIVE',
      paper: true,
    }
  }

  equity() {
    let v = this.state.cash
    for (const [sym, p] of Object.entries(this.state.positions)) {
      v += p.qty * (this.quotes[sym]?.price ?? p.last_price ?? p.avg_entry_price)
    }
    return v
  }

  async positions() {
    await this.load()
    return Object.entries(this.state.positions).map(([symbol, p]) => {
      const price = this.quotes[symbol]?.price ?? p.last_price ?? p.avg_entry_price
      return {
        symbol,
        qty: p.qty,
        avg_entry_price: p.avg_entry_price,
        current_price: price,
        market_value: round(p.qty * price, 2),
        unrealized_pl: round((price - p.avg_entry_price) * p.qty, 2),
        entry_session: p.entry_session,
        trade_id: p.trade_id,
      }
    })
  }

  async submitOrder({ symbol, qty, side, clientOrderId }) {
    await this.load()
    const price = this.price(symbol)
    if (!(price > 0)) throw new Error(`dry-run: no price for ${symbol}`)
    const order = {
      id: `dry-${sha(`${symbol}${side}${Date.now()}`)}`,
      symbol,
      qty,
      side,
      status: 'filled',
      filled_avg_price: price,
      filled_at: nowIso(),
      client_order_id: clientOrderId,
      dry_run: true,
    }
    if (side === 'buy') {
      const cost = qty * price
      if (cost > this.state.cash + 1e-6) throw new Error('dry-run: not enough cash')
      this.state.cash = round(this.state.cash - cost, 2)
      const pos = this.state.positions[symbol] || { qty: 0, avg_entry_price: price, entry_session: null }
      const newQty = pos.qty + qty
      pos.avg_entry_price = round((pos.avg_entry_price * pos.qty + price * qty) / newQty, 4)
      pos.qty = newQty
      pos.last_price = price
      this.state.positions[symbol] = pos
    } else {
      const pos = this.state.positions[symbol]
      if (!pos) throw new Error(`dry-run: no position in ${symbol}`)
      const sellQty = Math.min(qty, pos.qty)
      this.state.cash = round(this.state.cash + sellQty * price, 2)
      pos.qty -= sellQty
      pos.last_price = price
      if (pos.qty <= 0) delete this.state.positions[symbol]
    }
    this.state.orders.unshift(order)
    this.state.orders = this.state.orders.slice(0, 500)
    await this.save()
    return order
  }

  async closePosition(symbol) {
    const positions = await this.positions()
    const pos = positions.find((p) => p.symbol === symbol)
    if (!pos) return { id: null, note: 'no position' }
    return this.submitOrder({ symbol, qty: pos.qty, side: 'sell' })
  }

  async order(id) {
    await this.load()
    return this.state.orders.find((o) => o.id === id) || null
  }
}
