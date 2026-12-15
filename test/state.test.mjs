import test from 'node:test'
import assert from 'node:assert/strict'
import { performanceStats } from '../src/lib/state.mjs'

test('drawdown and daily returns are measured from the opening equity', () => {
  const r = performanceStats([
    { session: '2026-12-14', equity: 99000 },
    { session: '2026-12-15', equity: 101000 },
    { session: '2026-12-16', equity: 98980 },
  ], 100000)
  assert.deepEqual(r.daily_returns.map((d) => d.pnl), [-1000, 2000, -2020])
  assert.equal(r.max_drawdown_pct, -0.02)
  assert.equal(r.max_drawdown_from, '2026-12-15')
  assert.equal(r.max_drawdown_to, '2026-12-16')
})

test('an empty or rising curve has no drawdown', () => {
  assert.equal(performanceStats([], 100000).max_drawdown_pct, 0)
  assert.equal(performanceStats([{ session: '2026-12-14', equity: 100500 }], 100000).max_drawdown_pct, 0)
})
