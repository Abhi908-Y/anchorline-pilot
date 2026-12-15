import { round } from './util.mjs'

/**
 * Portfolio rules from the brief, as pure functions so they can be tested:
 *  - no single stock above max_position_pct of the portfolio
 *  - never run out of cash (min_cash_pct floor)
 *  - at most max_open_positions names
 *  - every position closed within max_hold_trading_days trading days
 */
export function sizePosition({ equity, cash, price, maxPositionPct, minCashPct, openPositions = 0, maxOpenPositions = Infinity }) {
  if (!(price > 0)) return { ok: false, qty: 0, notional: 0, reason: 'no price' }
  if (openPositions >= maxOpenPositions) return { ok: false, qty: 0, notional: 0, reason: `already at ${openPositions}/${maxOpenPositions} open positions` }
  const capByPct = equity * maxPositionPct
  const cashRoom = cash - equity * minCashPct
  const notional = Math.min(capByPct, cashRoom)
  if (notional < price) return { ok: false, qty: 0, notional: 0, reason: `no room: cash floor leaves $${round(cashRoom, 2)}` }
  const qty = Math.floor(notional / price)
  if (qty < 1) return { ok: false, qty: 0, notional: 0, reason: 'position too small for one share' }
  return { ok: true, qty, notional: round(qty * price, 2), reason: `capped at ${(maxPositionPct * 100).toFixed(1)}% of equity and cash floor` }
}

export function checkCaps({ equity, cash, positions, maxPositionPct, minCashPct, maxOpenPositions, newNotional = 0 }) {
  const problems = []
  const invested = positions.reduce((s, p) => s + Math.abs(p.marketValue), 0)
  for (const p of positions) {
    const pct = Math.abs(p.marketValue) / equity
    if (pct > maxPositionPct + 1e-9) problems.push(`${p.symbol} is ${(pct * 100).toFixed(1)}% of equity, above the ${(maxPositionPct * 100).toFixed(1)}% cap`)
  }
  if (positions.length > maxOpenPositions) problems.push(`${positions.length} open positions, above the ${maxOpenPositions} limit`)
  const cashAfter = cash - newNotional
  if (cashAfter < equity * minCashPct - 1e-9) problems.push(`order would leave cash at $${round(cashAfter, 2)}, below the ${(minCashPct * 100).toFixed(0)}% floor`)
  return { ok: problems.length === 0, problems }
}

const sessionOf = (d) => (typeof d === 'string' ? d : d?.date)

export function sessionIndex(calendar, date) {
  return calendar.findIndex((d) => sessionOf(d) === date)
}

export function tradingDaysHeld(calendar, entryDate, currentDate) {
  const a = sessionIndex(calendar, entryDate)
  const b = sessionIndex(calendar, currentDate)
  if (a === -1 || b === -1) return null
  return b - a
}

/**
 * Which open positions must be closed now: hold limit, stop-loss, take-profit.
 * `maxHoldTradingDays` counts the entry session as day 1, so a value of 3 closes
 * the position on the third session at the latest.
 */
export function dueExits({ positions, calendar, today, maxHoldTradingDays, stopLossPct, takeProfitPct, windowEnd = null }) {
  const out = []
  for (const p of positions) {
    // the pilot window is over: nothing may be held past its last session. This only
    // ever shortens a hold, never extends one.
    if (windowEnd && today >= windowEnd) {
      out.push({ symbol: p.symbol, qty: p.qty, reason: `pilot window ends ${windowEnd}: closing every open position`, kind: 'window' })
      continue
    }
    const held = tradingDaysHeld(calendar, p.entrySession, today)
    const pnlPct = p.avgEntryPrice ? (p.currentPrice - p.avgEntryPrice) / p.avgEntryPrice : 0
    if (held === null) continue
    if (held >= maxHoldTradingDays - 1) {
      out.push({ symbol: p.symbol, qty: p.qty, reason: `held ${held + 1} of ${maxHoldTradingDays} trading days (rule: close within ${maxHoldTradingDays})`, kind: 'time' })
    } else if (pnlPct <= -stopLossPct) {
      out.push({ symbol: p.symbol, qty: p.qty, reason: `stop-loss: ${(pnlPct * 100).toFixed(2)}% against entry`, kind: 'stop' })
    } else if (pnlPct >= takeProfitPct) {
      out.push({ symbol: p.symbol, qty: p.qty, reason: `take-profit: ${(pnlPct * 100).toFixed(2)}% above entry`, kind: 'target' })
    }
  }
  return out
}

/** A new position may only be opened away from the open and the close. */
export function withinEntryWindow(clock, { openMinute = 10, closeMinute = 20 } = {}) {
  if (!clock?.timestamp || !clock?.next_open || !clock?.next_close) return { ok: true, note: 'clock unavailable, window not enforced' }
  const now = new Date(clock.timestamp)
  const open = new Date(clock.next_open)
  const close = new Date(clock.next_close)
  const minutesFromOpen = (now - open) / 60000
  const minutesToClose = (close - now) / 60000
  if (minutesToClose <= closeMinute) return { ok: false, note: 'too close to the close' }
  if (minutesFromOpen < openMinute && minutesFromOpen > -60) return { ok: false, note: 'too close to the open' }
  return { ok: true, note: '' }
}
