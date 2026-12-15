import test from 'node:test'
import assert from 'node:assert/strict'
import { sizePosition, checkCaps, dueExits, tradingDaysHeld } from '../src/lib/risk.mjs'

test('position is capped at the percentage limit', () => {
  const r = sizePosition({ equity: 100000, cash: 100000, price: 100, maxPositionPct: 0.095, minCashPct: 0.2 })
  assert.equal(r.ok, true)
  assert.equal(r.qty, 95)
  assert.ok(r.notional <= 100000 * 0.095)
})

test('position is capped by the cash floor', () => {
  const r = sizePosition({ equity: 100000, cash: 25000, price: 100, maxPositionPct: 0.095, minCashPct: 0.2 })
  assert.equal(r.qty, 50) // only $5,000 above the $20,000 floor
})

test('no order when the cash floor leaves no room', () => {
  const r = sizePosition({ equity: 100000, cash: 20000, price: 100, maxPositionPct: 0.095, minCashPct: 0.2 })
  assert.equal(r.ok, false)
})

test('no order beyond the open-position limit', () => {
  const r = sizePosition({ equity: 100000, cash: 100000, price: 10, maxPositionPct: 0.095, minCashPct: 0.2, openPositions: 8, maxOpenPositions: 8 })
  assert.equal(r.ok, false)
})

test('caps catch an oversized holding and a breached cash floor', () => {
  const bad = checkCaps({
    equity: 100000, cash: 10000,
    positions: [{ symbol: 'AAPL', marketValue: 15000 }],
    maxPositionPct: 0.095, minCashPct: 0.2, maxOpenPositions: 8,
  })
  assert.equal(bad.ok, false)
  assert.ok(bad.problems.length >= 2)
})

test('exit is due on the configured session, not later', () => {
  const calendar = ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']
  const positions = [{ symbol: 'X', qty: 1, avgEntryPrice: 100, currentPrice: 100, entrySession: '2026-12-14' }]
  assert.equal(dueExits({ positions, calendar, today: '2026-12-14', maxHoldTradingDays: 2, stopLossPct: 0.06, takeProfitPct: 0.1 }).length, 0)
  // calendar entries may be strings or {date} objects
  assert.equal(dueExits({ positions, calendar: calendar.map((date) => ({ date })), today: '2026-12-15', maxHoldTradingDays: 2, stopLossPct: 0.06, takeProfitPct: 0.1 }).length, 1)
  // the pilot's own policy exits one session before the three-day rule
  assert.equal(dueExits({ positions, calendar, today: '2026-12-15', maxHoldTradingDays: 2, stopLossPct: 0.06, takeProfitPct: 0.1 }).length, 1)
  assert.equal(tradingDaysHeld(calendar, '2026-12-14', '2026-12-16'), 2)
})

test('nothing is held past the last session of the pilot window', () => {
  const calendar = ['2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21']
  const base = { calendar, maxHoldTradingDays: 2, stopLossPct: 0.06, takeProfitPct: 0.1, windowEnd: '2026-12-18' }
  const fresh = [{ symbol: 'X', qty: 1, avgEntryPrice: 100, currentPrice: 100, entrySession: '2026-12-18' }]
  // opened on the last session: the normal 2-session clock would run to 21 Dec, the window closes it on the 18th
  assert.equal(dueExits({ ...base, positions: fresh, today: '2026-12-17' }).length, 0)
  assert.equal(dueExits({ ...base, positions: fresh, today: '2026-12-18' })[0].kind, 'window')
  // even a position whose entry session is unknown is closed
  assert.equal(dueExits({ ...base, positions: [{ ...fresh[0], entrySession: null }], today: '2026-12-18' })[0].kind, 'window')
})

test('stop-loss and take-profit fire before the hold limit', () => {
  const calendar = ['2026-12-14', '2026-12-15', '2026-12-16']
  const down = dueExits({ positions: [{ symbol: 'X', qty: 1, avgEntryPrice: 100, currentPrice: 93, entrySession: '2026-12-14' }], calendar, today: '2026-12-14', maxHoldTradingDays: 3, stopLossPct: 0.06, takeProfitPct: 0.1 })
  assert.equal(down[0].kind, 'stop')
  const up = dueExits({ positions: [{ symbol: 'Y', qty: 1, avgEntryPrice: 100, currentPrice: 112, entrySession: '2026-12-14' }], calendar, today: '2026-12-14', maxHoldTradingDays: 3, stopLossPct: 0.06, takeProfitPct: 0.1 })
  assert.equal(up[0].kind, 'target')
})
