import test from 'node:test'
import assert from 'node:assert/strict'
import { Alpaca } from '../src/lib/alpaca.mjs'

test('this repo cannot place or close orders unless explicitly allowed', async () => {
  delete process.env.ANCHORLINE_ALLOW_ORDERS
  const a = new Alpaca({ keyId: 'k', secret: 's' })
  await assert.rejects(a.submitOrder({ symbol: 'AAPL', qty: 1, side: 'buy' }), /switched off/)
  await assert.rejects(a.closePosition('AAPL'), /switched off/)
})
