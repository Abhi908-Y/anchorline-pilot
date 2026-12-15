import test from 'node:test'
import assert from 'node:assert/strict'
import { applyFill } from '../src/lib/ledger.mjs'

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
