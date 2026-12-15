import { loadDotEnv } from '../src/lib/util.mjs'
loadDotEnv()
import { alpacaFromEnv } from '../src/lib/alpaca.mjs'

const a = alpacaFromEnv()
if (!a.ready) { console.log('no keys: set ALPACA_API_KEY_ID / ALPACA_API_SECRET_KEY'); process.exit(1) }
const acct = await a.account()
const clock = await a.clock()
const cal = await a.calendar(new Date().toISOString().slice(0, 10), new Date(Date.now() + 7 * 864e5).toISOString().slice(0, 10))
const pos = await a.positions()
console.log(JSON.stringify({
  account: { status: acct.status, currency: acct.currency, equity: Number(acct.equity), cash: Number(acct.cash), buying_power: Number(acct.buying_power), blocked: acct.trading_blocked, paper: a.baseUrl },
  clock: { is_open: clock.is_open, next_open: clock.next_open, next_close: clock.next_close, now: clock.timestamp },
  sessions: cal.slice(0, 6).map((c) => `${c.date} ${c.open}-${c.close}`),
  positions: pos.map((p) => ({ symbol: p.symbol, qty: p.qty, value: p.market_value })),
}, null, 1))
