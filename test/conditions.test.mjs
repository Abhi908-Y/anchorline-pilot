import test from 'node:test'
import assert from 'node:assert/strict'
import { parseInstruction, validateAll } from '../src/lib/conditions.mjs'

test('reads a multi-condition email the way Karthik would write it', () => {
  const { patch, unparsed } = parseInstruction(
    'Karthik here. From tomorrow, no single stock may be more than 7% of the portfolio. Also keep at least 30% in cash, sell within two trading days, and only trade healthcare names. Please stop trading AMZN and TSLA.',
  )
  assert.equal(patch.max_position_pct, 0.07)
  assert.equal(patch.min_cash_pct, 0.3)
  assert.equal(patch.max_hold_trading_days, 2)
  assert.deepEqual(patch.allowed_sectors, ['healthcare'])
  assert.deepEqual(patch.excluded_symbols, ['AMZN', 'TSLA'])
  assert.deepEqual(unparsed, [])
})

test('a pause is a pause, not a symbol exclusion', () => {
  const { patch } = parseInstruction('Please pause new positions until further notice.')
  assert.equal(patch.trading_enabled, false)
})

test('confidence and position-count phrasings both land', () => {
  const { patch } = parseInstruction('We need at least 25 completed trades; raise the confidence threshold to 70%. Cap positions at 5% and hold no more than 4 open positions.')
  assert.equal(patch.min_confidence, 0.7)
  assert.equal(patch.max_position_pct, 0.05)
  assert.equal(patch.max_open_positions, 4)
})

test('a JSON block wins and out-of-range values are rejected', () => {
  const { patch } = parseInstruction('conditions: ```json {"max_position_pct": 0.06, "min_cash_pct": 0.25} ```')
  const { ok, rejected } = validateAll(patch)
  assert.equal(ok.max_position_pct, 0.06)
  assert.equal(ok.min_cash_pct, 0.25)
  assert.equal(rejected.length, 0)

  const bad = validateAll({ max_position_pct: 0.4 })
  assert.equal(bad.rejected.length, 1)
  assert.match(bad.rejected[0].error, /between/)
})

test('an email with no condition change yields no patch', () => {
  const { patch } = parseInstruction('Thanks, the dashboard looks good. Talk tomorrow.')
  assert.deepEqual(patch, {})
})
