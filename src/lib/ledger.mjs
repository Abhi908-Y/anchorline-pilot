import { readJson, writeJson, nowIso, round, sha } from './util.mjs'

const PATH = 'data/trades.json'

export async function loadLedger(path = PATH) {
  return (await readJson(path, { trades: [], updated_at: null })) || { trades: [], updated_at: null }
}

export async function saveLedger(ledger, path = PATH) {
  ledger.updated_at = nowIso()
  await writeJson(path, ledger)
  return ledger
}

/**
 * Every trade carries the news event that caused it: the headline, the URL a
 * reviewer can open, the source, the event type and the confidence at entry.
 */
export function buildReason(event, { sourceWeight, extra = '' } = {}) {
  const parts = [
    `${event.source_name} reported: "${event.headline}"`,
    `Event type: ${event.event_label} (${event.direction}), confidence ${(event.confidence * 100).toFixed(0)}%.`,
    `Source weight at entry ${Number(sourceWeight ?? event.source_weight ?? 1).toFixed(2)} (trust prior ${event.source_trust}).`,
    `Published ${event.published_at}.`,
  ]
  if (event.corroborating_sources?.length) parts.push(`Also carried by: ${event.corroborating_sources.join(', ')}.`)
  if (extra) parts.push(extra)
  return {
    event_id: event.id,
    headline: event.headline,
    url: event.url,
    source: event.source,
    source_name: event.source_name,
    event_type: event.event_type,
    event_label: event.event_label,
    direction: event.direction,
    confidence: event.confidence,
    published_at: event.published_at,
    text: parts.join(' '),
  }
}

export async function openTrade({ event, qty, price, orderId, session, at = nowIso(), sourceWeight, mode = 'live', note = '', path = PATH }) {
  const ledger = await loadLedger(path)
  const trade = {
    id: `tr-${sha(`${event.id}|${session}|${Date.now()}`)}`,
    symbol: event.symbol,
    name: event.name,
    qty,
    side: 'long',
    status: 'open',
    mode,
    entry: { at, price: round(price, 4), order_id: orderId || null, session },
    exit: null,
    reason: buildReason(event, { sourceWeight, extra: note }),
    pnl: null,
    pnl_pct: null,
    hold_days: null,
  }
  ledger.trades.unshift(trade)
  await saveLedger(ledger, path)
  return trade
}

/**
 * Bring an open trade in line with what the broker actually did: the real fill
 * price replaces the pre-open reference price, and an order that never filled is
 * marked rejected. Returns true if the trade changed.
 */
export function applyFill(trade, order) {
  let changed = false
  const fill = Number(order?.filled_avg_price)
  if (fill > 0 && round(fill, 4) !== trade.entry.price) {
    trade.entry.price = round(fill, 4)
    changed = true
  }
  if (['canceled', 'rejected', 'expired', 'done_for_day'].includes(order?.status) && trade.status !== 'rejected') {
    trade.status = 'rejected'
    trade.rejected = { at: nowIso(), status: order.status, reason: order.reject_reason || order.status }
    changed = true
  }
  return changed
}

/**
 * A sell recorded before it filled carries the last known price (exit.provisional).
 * Once the broker reports the fill, the real price replaces it. A sell that never
 * happened reopens the trade so the next run exits it again. Returns 'filled',
 * 'reopened' or null.
 */
export function applyExitFill(trade, order) {
  if (trade.status !== 'closed' || !trade.exit?.provisional) return null
  const fill = Number(order?.filled_avg_price)
  if (order?.status === 'filled' && fill > 0) {
    const benchmark = trade.pnl_pct - trade.excess_pct
    trade.exit.price = round(fill, 4)
    delete trade.exit.provisional
    trade.pnl = round((trade.exit.price - trade.entry.price) * trade.qty, 2)
    trade.pnl_pct = round((trade.exit.price - trade.entry.price) / trade.entry.price, 5)
    trade.excess_pct = round(trade.pnl_pct - benchmark, 5)
    return 'filled'
  }
  // shortcut: a sell cancelled after a partial fill stays provisional, a human must look
  if (['canceled', 'rejected', 'expired', 'done_for_day'].includes(order?.status) && !(Number(order.filled_qty) > 0)) {
    trade.reopened = { at: nowIso(), status: order.status, order_id: trade.exit.order_id }
    Object.assign(trade, { status: 'open', exit: null, pnl: null, pnl_pct: null, excess_pct: null, hold_days: null })
    return 'reopened'
  }
  return null
}

export async function closeTrade(id, { price, orderId, at = nowIso(), session, exitReason, benchmarkPct = 0, holdDays = null, provisional = false, path = PATH }) {
  const ledger = await loadLedger(path)
  const trade = ledger.trades.find((t) => t.id === id)
  if (!trade) throw new Error(`unknown trade ${id}`)
  if (trade.status === 'closed') return trade
  trade.status = 'closed'
  trade.exit = { at, price: round(price, 4), order_id: orderId || null, session, reason: exitReason || 'scheduled exit', ...(provisional ? { provisional: true } : {}) }
  trade.pnl = round((price - trade.entry.price) * trade.qty, 2)
  trade.pnl_pct = round((price - trade.entry.price) / trade.entry.price, 5)
  trade.excess_pct = round(trade.pnl_pct - benchmarkPct, 5)
  trade.hold_days = holdDays ?? (session && trade.entry.session ? sessionsBetween(trade.entry.session, session) : null)
  await saveLedger(ledger, path)
  return trade
}

function sessionsBetween(a, b) {
  const d1 = new Date(`${a}T00:00:00Z`).getTime()
  const d2 = new Date(`${b}T00:00:00Z`).getTime()
  return Math.round((d2 - d1) / 864e5)
}

export function stats(ledger) {
  const closed = ledger.trades.filter((t) => t.status === 'closed')
  const open = ledger.trades.filter((t) => t.status === 'open')
  const wins = closed.filter((t) => t.pnl > 0)
  const grossWin = wins.reduce((s, t) => s + t.pnl, 0)
  const grossLoss = closed.filter((t) => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0)
  return {
    completed: closed.length,
    open: open.length,
    wins: wins.length,
    losses: closed.length - wins.length,
    win_rate: closed.length ? round(wins.length / closed.length, 4) : null,
    realized_pnl: round(closed.reduce((s, t) => s + (t.pnl || 0), 0), 2),
    avg_win: wins.length ? round(grossWin / wins.length, 2) : 0,
    avg_loss: closed.length - wins.length ? round(grossLoss / (closed.length - wins.length), 2) : 0,
    profit_factor: grossLoss ? round(Math.abs(grossWin / grossLoss), 2) : null,
    avg_hold_days: closed.length ? round(closed.reduce((s, t) => s + (t.hold_days || 0), 0) / closed.length, 2) : null,
  }
}

export function bySource(ledger) {
  const map = new Map()
  for (const t of ledger.trades.filter((x) => x.status === 'closed')) {
    const k = t.reason.source
    const row = map.get(k) || { source: k, name: t.reason.source_name, trades: 0, wins: 0, pnl: 0, excess: 0 }
    row.trades += 1
    if (t.pnl > 0) row.wins += 1
    row.pnl = round(row.pnl + (t.pnl || 0), 2)
    row.excess = round(row.excess + (t.excess_pct || 0), 5)
    map.set(k, row)
  }
  return [...map.values()]
}
