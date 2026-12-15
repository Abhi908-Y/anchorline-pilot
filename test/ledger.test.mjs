import test from 'node:test'
import assert from 'node:assert/strict'
import { applyFill, applyExitFill } from '../src/lib/ledger.mjs'

const trade = () => ({ status: 'open', entry: { price: 159.87 } })

test('the actual fill replaces the pre-open reference price', () => {
  const t = trade()
  assert.equal(applyFill(t, { status: 'filled', filled_avg_price: '150.85' }), true)
  assert.equal(t.entry.price, 150.85)
  assert.equal(applyFill(t, { status: 'filled', filled_avg_price: '150.85' }), false)
})

test('an unfilled order keeps its price and a cancelled one is rejected', () => {
  const t = trade()
  assert.equal(applyFill(t, { status: 'accepted', filled_avg_price: null }), false)
  assert.equal(t.entry.price, 159.87)
  assert.equal(applyFill(t, { status: 'canceled' }), true)
  assert.equal(t.status, 'rejected')
})

const sold = () => ({ status: 'closed', qty: 10, entry: { price: 100 }, pnl: 20, pnl_pct: 0.02, excess_pct: 0.02, hold_days: 2, exit: { price: 102, order_id: 'o1', provisional: true } })

test('a provisional exit takes the real fill and the P&L is recomputed', () => {
  const t = sold()
  assert.equal(applyExitFill(t, { status: 'filled', filled_avg_price: '105' }), 'filled')
  assert.equal(t.exit.price, 105)
  assert.equal(t.exit.provisional, undefined)
  assert.equal(t.pnl, 50)
  assert.equal(t.pnl_pct, 0.05)
  assert.equal(applyExitFill(t, { status: 'filled', filled_avg_price: '105' }), null)
})

test('a sell that is still queued changes nothing, a sell that never happened reopens the trade', () => {
  const t = sold()
  assert.equal(applyExitFill(t, { status: 'accepted', filled_avg_price: null }), null)
  assert.equal(t.status, 'closed')
  assert.equal(applyExitFill(t, { status: 'canceled' }), 'reopened')
  assert.equal(t.status, 'open')
  assert.equal(t.exit, null)
  assert.equal(t.pnl, null)
})

test('a final exit is never touched and a partly filled cancelled sell is left for a human', () => {
  const final = { ...sold(), exit: { price: 102, order_id: 'o1' } }
  assert.equal(applyExitFill(final, { status: 'filled', filled_avg_price: '105' }), null)
  const partial = sold()
  assert.equal(applyExitFill(partial, { status: 'canceled', filled_qty: '4', filled_avg_price: '104' }), null)
  assert.equal(partial.status, 'closed')
})
