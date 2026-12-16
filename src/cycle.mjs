#!/usr/bin/env node
/**
 * Anchorline pilot cycle.
 *
 *   node src/cycle.mjs --mode=preopen        # inbox, news, entries, report
 *   node src/cycle.mjs --mode=intraday       # exits, stop-loss/take-profit, sync
 *   node src/cycle.mjs --mode=close          # final exits, reconcile, source learning
 *   node src/cycle.mjs --mode=report         # compose and send the evening email
 *   node src/cycle.mjs --mode=inbox          # condition-change emails only
 *   node src/cycle.mjs --mode=all            # everything, in order
 *   add --dry-run to rehearse against a simulated book (no account needed)
 *
 * It is designed to be run by a scheduler (GitHub Actions cron) with nobody
 * watching: every step is idempotent, every decision is written down, and a
 * failure in one step does not take down the record of the others.
 */
import { loadDotEnv } from './lib/util.mjs'
import { loadPilot, applyChanges, conditionsHistory } from './lib/config.mjs'
import { alpacaFromEnv } from './lib/alpaca.mjs'
import { PaperBroker } from './lib/broker.mjs'
import { getQuotes } from './lib/prices.mjs'
import { loadSources, fetchAllNews } from './lib/news.mjs'
import { buildEvents } from './lib/events.mjs'
import { sizePosition, checkCaps, dueExits, withinEntryWindow, tradingDaysHeld } from './lib/risk.mjs'
import { loadLedger, saveLedger, openTrade, closeTrade, applyFill, applyExitFill, stats } from './lib/ledger.mjs'
import { loadWeights, weightOf, recordOutcome } from './lib/sources.mjs'
import { loadPricing, priceUsage, blankUsage } from './lib/cost.mjs'
import { buildState } from './lib/state.mjs'
import { composeReport } from './lib/report.mjs'
import { fetchInbound, sendEmail, emailConfigured, fromAddress } from './lib/email.mjs'
import { interpretEmail, describeChanges } from './lib/conditions.mjs'
import { readJson, writeJson, appendJsonl, readJsonl, nowIso, etDate, log, money, round, sha } from './lib/util.mjs'

loadDotEnv()
const argv = process.argv.slice(2)
const arg = (name, def = null) => {
  const hit = argv.find((a) => a.startsWith(`--${name}=`))
  return hit ? hit.split('=').slice(1).join('=') : def
}
const mode = arg('mode', 'all')
const dry = argv.includes('--dry-run') || process.env.DRY_RUN === '1'
const wantReport = argv.includes('--send-report') || mode === 'report'

const paths = dry
  ? { trades: 'data/dry-run/trades.json', weights: 'data/dry-run/source-weights.json', usage: 'data/dry-run/usage.json', inbox: 'data/dry-run/inbox.json', pending: 'data/dry-run/pending-changes.json', reports: 'data/dry-run/reports.jsonl', activity: 'data/dry-run/activity.jsonl', portfolio: 'data/dry-run/portfolio.json' }
  : { trades: 'data/trades.json', weights: 'data/source-weights.json', usage: 'data/usage.json', inbox: 'data/inbox.json', pending: 'data/pending-changes.json', reports: 'data/reports.jsonl', activity: 'data/activity.jsonl', portfolio: null }

const HOLIDAYS = ['2026-12-25', '2027-01-01', '2027-01-18', '2027-02-15']

function weekdays(startIso, endIso) {
  const out = []
  const d = new Date(`${startIso}T00:00:00Z`)
  const end = new Date(`${endIso}T00:00:00Z`)
  while (d <= end) {
    const dow = d.getUTCDay()
    const iso = d.toISOString().slice(0, 10)
    if (dow !== 0 && dow !== 6 && !HOLIDAYS.includes(iso)) out.push(iso)
    d.setUTCDate(d.getUTCDate() + 1)
  }
  return out
}

function etNow() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short',
  }).formatToParts(new Date())
  const get = (t) => parts.find((p) => p.type === t)?.value
  return { date: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')), minute: Number(get('minute')), weekday: get('weekday') }
}

function syntheticClock(calendar) {
  const now = etNow()
  const minutes = now.hour * 60 + now.minute
  const isWeekday = !['Sat', 'Sun'].includes(now.weekday)
  const isOpen = isWeekday && minutes >= 570 && minutes < 960
  const today = calendar.includes(now.date) ? now.date : null
  const nextSession = calendar.find((d) => d >= now.date) || now.date
  return {
    timestamp: new Date().toISOString(),
    is_open: isOpen,
    next_open: `${isOpen ? today : nextSession}T09:30:00-05:00`,
    next_close: `${isOpen ? today : nextSession}T16:00:00-05:00`,
    synthetic: true,
  }
}

async function loadUsage() {
  return (await readJson(paths.usage, blankUsage())) || blankUsage()
}

async function bumpUsage(patch) {
  const usage = await loadUsage()
  for (const [k, v] of Object.entries(patch)) usage[k] = (usage[k] || 0) + v
  await writeJson(paths.usage, usage)
  return usage
}

async function activity(entry) {
  await appendJsonl(paths.activity, { at: nowIso(), mode, dry, ...entry })
}

/* ------------------------------------------------------------------ inbox */

// The repo and dashboard are public. Mail from anyone but the allowlist is somebody's
// private inbox: keep only that it arrived, never who sent it or what it said.
const scrub = (r) => (r.allowed ? r : { uid: r.uid, date: r.date, allowed: false, acted: false, summary: 'ignored: sender is not on the pilot allowlist' })

async function processInbox(cfg) {
  const inboxState = (await readJson(paths.inbox, { seen: [], messages: [] })) || { seen: [], messages: [] }
  inboxState.messages = (inboxState.messages || []).map(scrub)
  const { configured, messages } = await fetchInbound({
    sinceDays: 4,
    allowlist: cfg.inbox_allowlist || [],
    seenUids: inboxState.seen,
  })
  if (!configured) {
    log('inbox', 'email not configured: skipping inbound processing')
    return { configured: false, handled: [], messages: inboxState.messages.slice(-10) }
  }
  const handled = []
  for (const msg of messages) {
    inboxState.seen.push(msg.uid)
    const record = {
      uid: msg.uid, from: msg.from, subject: msg.subject, date: msg.date,
      allowed: msg.allowed, acted: false, summary: '', excerpt: (msg.text || '').slice(0, 600),
    }
    if (!msg.allowed) {
      handled.push(scrub(record))
      continue
    }
    const parsed = await interpretEmail(msg, { apiKey: process.env.GOOGLE_API_KEY })
    const ok = parsed.validated?.ok || {}
    const rejected = parsed.validated?.rejected || []
    if (!Object.keys(ok).length) {
      record.summary = rejected.length
        ? `no change applied: ${rejected.map((r) => r.error).join('; ')}`
        : 'no condition change found in this email'
      await sendEmail({
        to: msg.from,
        subject: `Re: ${msg.subject}`,
        text: `Read your email. I could not find a change to the pilot conditions in it, so nothing was changed.\n\nIf you meant to change something, write it as a plain instruction (for example "no single stock above 7% of the portfolio", "keep 25% in cash", "sell within two trading days", "stop trading XYZ") and I will apply it and confirm.\n\nCurrent rules: ${JSON.stringify(cfg, null, 1)}`,
      })
      handled.push(record)
      continue
    }
    const quote = parsed.evidence?.map((e) => e.quote).join(' | ') || ''
    if (parsed.effective === 'next_session') {
      const pending = (await readJson(paths.pending, { items: [] })) || { items: [] }
      pending.items.push({ patch: ok, meta: { source: 'email', from: msg.from, email_id: msg.uid, subject: msg.subject, quote }, apply_on: null, queued_at: nowIso() })
      await writeJson(paths.pending, pending)
      record.summary = `queued for the next session: ${JSON.stringify(ok)}`
      record.acted = true
    } else {
      const res = await applyChanges(ok, { source: 'email', from: msg.from, email_id: msg.uid, subject: msg.subject, quote })
      record.summary = `applied ${describeChanges(res.applied)}${rejected.length ? `; rejected ${rejected.map((r) => r.error).join('; ')}` : ''}`
      record.acted = res.applied.length > 0
      await sendEmail({
        to: msg.from,
        subject: `Re: ${msg.subject}`,
        text: `Applied from now on.\n\n${res.applied.map((a) => `- ${a.key}: ${JSON.stringify(a.before)} -> ${JSON.stringify(a.after)}`).join('\n') || '- nothing changed'}\n${rejected.length ? `\nNot applied: ${rejected.map((r) => `${r.key} (${r.error})`).join('; ')}` : ''}\n\nEvery later cycle reads these values, and the change is on the dashboard's conditions log with your email quoted.`,
      })
    }
    await bumpUsage({ emails_sent: record.acted ? 1 : 1 })
    handled.push(record)
  }
  inboxState.messages = [...(inboxState.messages || []), ...handled].slice(-200)
  await writeJson(paths.inbox, inboxState)
  log('inbox', `${handled.length} message(s) processed`)
  return { configured: true, handled, messages: inboxState.messages.slice(-10) }
}

async function applyPendingChanges(cfg) {
  const pending = (await readJson(paths.pending, { items: [] })) || { items: [] }
  if (!pending.items.length) return []
  const applied = []
  const keep = []
  for (const item of pending.items) {
    const res = await applyChanges(item.patch, item.meta)
    if (res.applied.length) applied.push(...res.applied)
    keep.push(item)
  }
  await writeJson(paths.pending, { items: [] })
  if (applied.length) log('inbox', `applied queued changes: ${applied.map((a) => a.key).join(', ')}`)
  return applied
}

/* ------------------------------------------------------------------ trade */

async function runExits({ cfg, broker, positions, ledger, today, calendar }) {
  const exits = dueExits({
    positions: positions.map((p) => ({
      symbol: p.symbol,
      qty: p.qty,
      avgEntryPrice: Number(p.avg_entry_price),
      currentPrice: Number(p.current_price),
      entrySession: p.entry_session,
    })),
    calendar,
    today,
    maxHoldTradingDays: Math.min(cfg.exit_after_trading_days || cfg.max_hold_trading_days, cfg.max_hold_trading_days),
    stopLossPct: cfg.stop_loss_pct,
    takeProfitPct: cfg.take_profit_pct,
    windowEnd: cfg.pilot_end,
  })
  const done = []
  for (const x of exits) {
    const trade = ledger.trades.find((t) => t.status === 'open' && t.symbol === x.symbol)
    if (!trade) continue
    try {
      const order = await broker.closePosition(x.symbol)
      // a sell queued for the open has no fill yet: record the last price as provisional, reconcile() swaps in the real fill
      const provisional = Boolean(order?.id) && !(Number(order?.filled_avg_price) > 0)
      const price = Number(order?.filled_avg_price) || Number(order?.price) || positions.find((p) => p.symbol === x.symbol)?.current_price
      const closed = await closeTrade(trade.id, {
        price,
        orderId: order?.id || null,
        session: today,
        exitReason: x.reason,
        holdDays: (tradingDaysHeld(sessionDates, trade.entry.session, today) ?? 0) + 1,
        provisional,
        path: paths.trades,
      })
      if (!provisional) {
        await recordOutcome({
          sourceId: trade.reason.source,
          sourceName: trade.reason.source_name,
          pnlPct: closed.pnl_pct,
          tradeId: trade.id,
          floor: cfg.source_weight_floor,
          path: paths.weights,
        })
      }
      await bumpUsage({ orders: 1 })
      done.push({ symbol: x.symbol, kind: x.kind, pnl: closed.pnl, pnl_pct: closed.pnl_pct, reason: x.reason })
      await activity({ step: 'exit', symbol: x.symbol, kind: x.kind, pnl: closed.pnl })
    } catch (e) {
      log('exit', `failed to close ${x.symbol}: ${e.message}`)
      await activity({ step: 'exit-failed', symbol: x.symbol, error: e.message })
    }
  }
  return done
}

async function decideAndEnter({ cfg, events, broker, account, positions, ledger, today, dryRun }) {
  const decisions = []
  // A symbol counts as held if the broker reports it OR the ledger has an open
  // trade for it: an order queued for the open is not a position yet, and
  // re-buying it would double the position.
  const openSymbols = new Set([
    ...positions.map((p) => p.symbol),
    ...ledger.trades.filter((t) => t.status === 'open').map((t) => t.symbol),
  ])
  let openedToday = ledger.trades.filter((t) => t.entry?.session === today).length
  const equity = Number(account.equity)
  const cash = Number(account.cash)

  for (const ev of events) {
    const base = { symbol: ev.symbol, headline: ev.headline, url: ev.url, source: ev.source, confidence: ev.confidence, event_type: ev.event_type, direction: ev.direction }
    if (cfg.pilot_end && today > cfg.pilot_end) { decisions.push({ ...base, action: 'skip', reason: `the pilot window ended ${cfg.pilot_end}` }); continue }
    if (!cfg.trading_enabled) { decisions.push({ ...base, action: 'skip', reason: 'trading is paused by a condition change' }); continue }
    if (ev.direction !== 'bullish') { decisions.push({ ...base, action: 'skip', reason: `${ev.direction} event, the pilot only takes long positions on positive news` }); continue }
    if (ev.confidence < cfg.min_confidence - 1e-9) { decisions.push({ ...base, action: 'skip', reason: `confidence ${(ev.confidence * 100).toFixed(0)}% is below the ${(cfg.min_confidence * 100).toFixed(0)}% gate` }); continue }
    if (openSymbols.has(ev.symbol)) { decisions.push({ ...base, action: 'skip', reason: 'already holds this name' }); continue }
    if (openedToday >= cfg.max_new_positions_per_day) { decisions.push({ ...base, action: 'skip', reason: `already opened ${openedToday} positions this session (limit ${cfg.max_new_positions_per_day})` }); continue }
    const size = sizePosition({
      equity, cash,
      price: ev.price,
      maxPositionPct: cfg.max_position_pct,
      minCashPct: cfg.min_cash_pct,
      openPositions: positions.length,
      maxOpenPositions: cfg.max_open_positions,
    })
    if (!size.ok) { decisions.push({ ...base, action: 'skip', reason: size.reason }); continue }
    const caps = checkCaps({
      equity, cash, positions: positions.map((p) => ({ symbol: p.symbol, marketValue: p.market_value })),
      maxPositionPct: cfg.max_position_pct, minCashPct: cfg.min_cash_pct, maxOpenPositions: cfg.max_open_positions,
      newNotional: size.notional,
    })
    if (!caps.ok) { decisions.push({ ...base, action: 'skip', reason: caps.problems.join('; ') }); continue }

    try {
      const order = await broker.submitOrder({ symbol: ev.symbol, qty: size.qty, side: 'buy', clientOrderId: `alp-${ev.id}-${today}` })
      const fill = Number(order?.filled_avg_price) || ev.price
      await openTrade({
        event: ev, qty: size.qty, price: fill, orderId: order?.id, session: today,
        sourceWeight: ev.source_weight, mode: dryRun ? 'dry-run' : 'live', path: paths.trades,
      })
      await bumpUsage({ orders: 1 })
      openedToday += 1
      openSymbols.add(ev.symbol)
      decisions.push({ ...base, action: 'buy', qty: size.qty, notional: size.notional, reason: `opened ${size.qty} shares at ${money(fill)} (${money(size.notional)}, ${(size.notional / equity * 100).toFixed(1)}% of equity)` })
      await activity({ step: 'buy', symbol: ev.symbol, qty: size.qty, notional: size.notional })
    } catch (e) {
      decisions.push({ ...base, action: 'error', reason: e.message })
      await activity({ step: 'buy-failed', symbol: ev.symbol, error: e.message })
    }
  }
  return decisions
}

/**
 * Alpaca positions carry no entry date, but the hold rule is measured in trading
 * sessions, so every position is joined to the ledger trade that opened it.
 */
function withEntrySession(positions, ledger) {
  return positions.map((p) => {
    const trade = ledger.trades.find((t) => t.status === 'open' && t.symbol === p.symbol)
    return {
      ...p,
      entry_session: p.entry_session || trade?.entry?.session || null,
      trade_id: p.trade_id || trade?.id || null,
    }
  })
}

async function reconcile({ broker, ledger, positions, cfg }) {
  let changed = 0
  // pass 0: sells recorded before they filled get the real fill price, or reopen if the sell never happened
  for (const t of ledger.trades.filter((x) => x.status === 'closed' && x.exit?.provisional && x.exit.order_id)) {
    if (broker.isDryRun) continue
    try {
      const result = applyExitFill(t, await broker.order(t.exit.order_id))
      if (result) changed += 1
      if (result === 'filled') {
        await recordOutcome({ sourceId: t.reason.source, sourceName: t.reason.source_name, pnlPct: t.pnl_pct, tradeId: t.id, floor: cfg.source_weight_floor, path: paths.weights })
      }
    } catch { /* order lookup is best effort */ }
  }
  const openTrades = ledger.trades.filter((t) => t.status === 'open')
  // pass 1: real fill prices; an order the broker never filled is not a trade
  for (const t of openTrades) {
    if (t.entry.order_id && !broker.isDryRun) {
      try {
        if (applyFill(t, await broker.order(t.entry.order_id))) changed += 1
      } catch { /* order lookup is best effort */ }
    }
  }
  // saved before pass 2: closeTrade() reloads the ledger from disk
  if (changed) await saveLedger(ledger, paths.trades)
  // pass 2: positions the broker no longer reports
  for (const t of openTrades) {
    if (t.status === 'rejected') continue
    const stillThere = positions.find((p) => p.symbol === t.symbol)
    if (!stillThere && (await orderFilled(broker, t))) {
      const price = t.entry.price
      await closeTrade(t.id, { price, session: null, exitReason: 'broker no longer reports this position; closed at last known price', path: paths.trades })
      changed += 1
    }
  }
  return changed
}

async function orderFilled(broker, trade) {
  if (!trade.entry.order_id || broker.isDryRun) return true
  try {
    const order = await broker.order(trade.entry.order_id)
    return order?.status === 'filled' || order?.status === 'partially_filled'
  } catch {
    return true
  }
}

/* -------------------------------------------------------------------- run */

async function main() {
  const startedAt = Date.now()
  log('cycle', `mode=${mode} dryRun=${dry} report=${wantReport}`)
  let cfg = await loadPilot()

  if (mode === 'inbox' || mode === 'preopen' || mode === 'all') {
    // a broken mailbox must never stop trading, exits or the report
    try { await processInbox(cfg) } catch (e) {
      log('inbox', `inbox unavailable, continuing without it: ${e.message}`)
      await activity({ step: 'inbox-failed', error: String(e.message) })
    }
    await applyPendingChanges(cfg)
    cfg = await loadPilot()
  }

  const calendar = await (async () => {
    const from = new Date(Date.now() - 20 * 864e5).toISOString().slice(0, 10)
    const to = new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10)
    if (!dry) {
      try {
        const a = alpacaFromEnv()
        if (a.ready) {
          const cal = await a.calendar(from, to)
          if (Array.isArray(cal) && cal.length) return cal.map((c) => ({ date: c.date, open: c.open, close: c.close }))
        }
      } catch (e) { log('calendar', `alpaca calendar unavailable: ${e.message}`) }
    }
    return weekdays(from, to).map((date) => ({ date, open: '09:30', close: '16:00' }))
  })()

  const today = etDate()
  const sessionDates = calendar.map((c) => c.date)

  const sources = await loadSources()
  const weights = await loadWeights(paths.weights)
  let ledger = await loadLedger(paths.trades)

  const liveBroker = dry ? null : alpacaFromEnv()
  const quotes = {}
  const broker = dry ? new PaperBroker({ quotes, path: paths.portfolio }) : liveBroker

  if (!dry && !broker.ready) {
    log('cycle', 'no Alpaca keys: nothing can be traded. Re-run with --dry-run to rehearse, or set ALPACA_API_KEY_ID / ALPACA_API_SECRET_KEY.')
  }

  const clock = dry || !broker.ready ? syntheticClock(sessionDates) : await broker.clock().catch(() => syntheticClock(sessionDates))
  let account = dry || !broker.ready
    ? { equity: 100000, cash: 100000, status: 'SIMULATED' }
    : await broker.account()
  let positions = dry || !broker.ready ? [] : withEntrySession(await broker.positions(), ledger)
  if (broker.isDryRun) {
    await broker.load()
    account = await broker.account()
    positions = await broker.positions()
  }
  if (positions.length) {
    Object.assign(quotes, await getQuotes(positions.map((p) => p.symbol), { alpaca: dry ? null : broker }))
  }

  // real fill prices first, so exit P&L, the report and the dashboard use what Alpaca filled
  if (mode !== 'inbox' && broker.ready && !dry) {
    await reconcile({ broker, ledger, positions, cfg })
    ledger = await loadLedger(paths.trades)
    positions = withEntrySession(positions, ledger)
  }

  // read-only unless this is a rehearsal: the live account is traded by Instinct, this repo only reports on it
  const ordersAllowed = dry || process.env.ANCHORLINE_ALLOW_ORDERS === '1'
  if (!ordersAllowed) log('cycle', 'read-only: no orders are placed from this repo (the account is traded by Instinct)')

  // exits first: freeing cash and honouring the 3-day rule matters more than a new idea
  let exits = []
  if (ordersAllowed && ['intraday', 'close', 'all', 'preopen'].includes(mode) && (broker.ready || dry)) {
    exits = await runExits({ cfg, broker, positions, ledger, today, calendar: sessionDates })
    if (exits.length) {
      ledger = await loadLedger(paths.trades)
      positions = broker.isDryRun ? await broker.positions() : withEntrySession(await broker.positions().catch(() => positions), ledger)
      account = broker.isDryRun ? await broker.account() : await broker.account().catch(() => account)
    }
  }

  // new positions
  let events = []
  let decisions = []
  if (ordersAllowed && ['preopen', 'all'].includes(mode)) {
    const news = await fetchAllNews(sources, { sinceHours: 26 })
    await bumpUsage({ news_items: news.items.length })
    events = buildEvents(news.items, { sources, weights, cfg })
    const candidates = events
      .filter((e) => e.direction === 'bullish' && e.confidence >= cfg.min_confidence - 1e-9)
      .filter((e) => !positions.some((p) => p.symbol === e.symbol))
      .slice(0, 18)
    if (candidates.length) {
      Object.assign(quotes, await getQuotes(candidates.map((e) => e.symbol), { alpaca: dry ? null : broker }))
      for (const ev of events) ev.price = quotes[ev.symbol]?.price ?? ev.price ?? null
    }
    await writeJson(dry ? 'data/dry-run/events.json' : 'data/events.json', { generated_at: nowIso(), events })
    const gate = withinEntryWindow(clock)
    if (gate.ok && cfg.trading_enabled) {
      decisions = await decideAndEnter({ cfg, events, broker, account, positions, ledger, today, dryRun: dry })
    } else {
      decisions = events.slice(0, 10).map((ev) => ({ symbol: ev.symbol, headline: ev.headline, confidence: ev.confidence, action: 'skip', reason: gate.ok ? 'trading is paused by a condition change' : gate.note }))
    }
    await writeJson(dry ? 'data/dry-run/decisions.json' : 'data/decisions.json', { session: today, at: nowIso(), decisions })
    ledger = await loadLedger(paths.trades)
    positions = broker.isDryRun ? await broker.positions() : withEntrySession(await broker.positions().catch(() => positions), ledger)
    account = broker.isDryRun ? await broker.account() : await broker.account().catch(() => account)
  } else {
    // keep the last news-cycle record on the dashboard between cycles
    const last = await readJson(dry ? 'data/dry-run/decisions.json' : 'data/decisions.json', null)
    if (last && last.session === today) decisions = last.decisions
  }

  const usage = await bumpUsage({ cycles: 1 })
  const pricing = await loadPricing()
  const cost = priceUsage(usage, pricing)
  const conditionsLog = await conditionsHistory()
  const inboxState = (await readJson(paths.inbox, { messages: [] })) || { messages: [] }

  // S&P 500 (SPY) from the day before the pilot; a data failure must never fail the cycle
  let benchmark = null
  if (!dry && broker.ready) {
    try {
      const bars = await broker.bars('SPY', new Date(Date.parse(cfg.pilot_start) - 7 * 864e5).toISOString().slice(0, 10), today)
      const day = (b) => b.t.slice(0, 10)
      const before = bars.filter((b) => day(b) < cfg.pilot_start).pop()
      if (before) benchmark = { baseline: before.c, closes: bars.filter((b) => day(b) >= cfg.pilot_start).map((b) => ({ session: day(b), close: b.c })) }
    } catch (e) { log('benchmark', `S&P 500 data unavailable: ${e.message.split('\n')[0]}`) }
  }

  const state = await buildState({
    mode: dry ? 'dry-run' : 'live',
    benchmark,
    cfg, account, positions, ledger, weights, sources,
    conditionsLog, cost, usage,
    emails: { inbound: (inboxState.messages || []).map(scrub).slice(-8), report_to: cfg.report_to, from: fromAddress(), configured: emailConfigured() },
    clock, calendar, today, events, decisions,
    activity: [],
    startingEquity: dry ? 100000 : 100000,
  })

  // backup cron runs fire up to an hour after the first one: send the report once
  const recent = mode === 'report' ? false : (await readJsonl(paths.reports)).some((r) => r.sent && Date.now() - Date.parse(r.at) < 90 * 60e3)
  if (wantReport && recent) log('report', 'a report was already sent in the last 90 minutes; skipping the duplicate')
  if (wantReport && !recent) {
    const { subject, text, html } = composeReport(state, { session: today, dryRun: dry })
    // a mail failure must not lose the day's record: log it and carry on
    const res = await sendEmail({ to: cfg.report_to, subject, text, html }).catch((e) => ({ sent: false, reason: `send-failed: ${e.message.split('\n')[0]}` }))
    await appendJsonl(paths.reports, { at: nowIso(), session: today, to: cfg.report_to, subject, sent: res.sent, reason: res.reason || null, message_id: res.messageId || null })
    if (res.sent) await bumpUsage({ emails_sent: 1 })
    log('report', res.sent ? `sent to ${cfg.report_to}` : `not sent (${res.reason}); content written to data/last-report.txt`)
    await writeJson(dry ? 'data/dry-run/last-report.json' : 'data/last-report.json', { subject, text, html, at: nowIso(), sent: res.sent })
  }

  const summary = {
    mode, dry, session: today,
    equity: round(state.portfolio.equity, 2),
    return_pct: state.portfolio.return_pct,
    cash_pct: state.portfolio.cash_pct,
    positions: state.portfolio.open_positions,
    completed: state.stats.completed,
    exits: exits.length,
    decisions: decisions.filter((d) => d.action === 'buy').length,
    events: events.length,
    ms: Date.now() - startedAt,
  }
  await activity({ step: 'cycle-complete', ...summary })
  log('cycle', 'done', summary)
  console.log(JSON.stringify(summary))
}

main().catch(async (e) => {
  log('cycle', `FAILED: ${e.stack || e.message}`)
  await appendJsonl(paths.activity, { at: nowIso(), mode, dry, step: 'cycle-failed', error: String(e.message) })
  process.exitCode = 1
})
