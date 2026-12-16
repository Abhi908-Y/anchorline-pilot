import { writeJson, nowIso, round, readJson } from './util.mjs'
import { stats } from './ledger.mjs'
import { sectorOf } from './universe.mjs'

const CURVE = (mode) => (mode === 'live' ? 'data/equity-curve.json' : 'data/dry-run/equity-curve.json')
const STATE = (mode) => (mode === 'live' ? 'data/state.json' : 'data/dry-run/state.json')

// the pilot window ends the hold clock early; null (unknown) stays null
const minDate = (a, b) => (a && b ? (a < b ? a : b) : a)

export async function appendCurve(mode, session, equity, cash) {
  const path = CURVE(mode)
  const curve = (await readJson(path, { points: [] })) || { points: [] }
  const existing = curve.points.find((p) => p.session === session)
  if (existing) {
    existing.equity = round(equity, 2)
    existing.cash = round(cash, 2)
  } else {
    curve.points.push({ session, equity: round(equity, 2), cash: round(cash, 2) })
    curve.points.sort((a, b) => a.session.localeCompare(b.session))
  }
  await writeJson(path, curve)
  return curve.points
}

/**
 * Day-by-day returns and the worst peak-to-valley fall, from the end-of-session
 * curve measured against the opening equity. Pure: it cannot fail a cycle.
 */
export function performanceStats(curve, startingEquity) {
  const points = [{ session: null, equity: startingEquity }, ...curve]
  const daily = []
  let peak = points[0]
  let maxDd = 0, from = null, to = null
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    if (i > 0) {
      const prev = points[i - 1]
      daily.push({ session: p.session, equity: p.equity, pnl: round(p.equity - prev.equity, 2), return_pct: round((p.equity - prev.equity) / prev.equity, 5) })
    }
    if (p.equity > peak.equity) peak = p
    const dd = (p.equity - peak.equity) / peak.equity
    if (dd < maxDd) { maxDd = dd; from = peak.session; to = p.session }
  }
  return { max_drawdown_pct: round(maxDd, 5), max_drawdown_from: from, max_drawdown_to: to, daily_returns: daily }
}

/**
 * One public JSON document that the dashboard reads. Deliberately contains no
 * secrets: no API keys, no account numbers, no email bodies beyond the
 * instruction lines that changed a condition.
 */
// The S&P 500 as if the starting capital had been put in the index on the day before the pilot.
export function benchmarkCurve(closes, baseline, startingEquity) {
  if (!baseline || !closes?.length) return []
  return closes.map((c) => ({ session: c.session, value: round(startingEquity * c.close / baseline, 2) }))
}

export async function buildState({
  mode, cfg, account, positions, ledger, weights, sources, conditionsLog,
  cost, usage, emails, clock, calendar, today, events, decisions, activity, startingEquity = 100000, benchmark = null,
}) {
  const curve = await appendCurve(mode, today, account.equity, account.cash)
  const perf = performanceStats(curve, startingEquity)
  const benchCurve = benchmark ? benchmarkCurve(benchmark.closes, benchmark.baseline, startingEquity) : []
  const benchReturn = benchCurve.length ? round(benchCurve[benchCurve.length - 1].value / startingEquity - 1, 5) : null
  const portfolioReturn = round((account.equity - startingEquity) / startingEquity, 5)
  const s = {
    ...stats(ledger), max_drawdown_pct: perf.max_drawdown_pct, max_drawdown_from: perf.max_drawdown_from, max_drawdown_to: perf.max_drawdown_to,
    benchmark_return_pct: benchReturn, excess_return_pct: benchReturn == null ? null : round(portfolioReturn - benchReturn, 5),
  }
  const prev = curve.filter((p) => p.session < today).slice(-1)[0]
  const dayPnl = prev ? round(account.equity - prev.equity, 2) : 0
  const sessions = calendar.map((c) => c.date)
  const dayNumber = Math.max(1, sessions.filter((d) => d >= cfg.pilot_start && d <= today).length)

  const positionRows = positions.map((p) => {
    const trade = ledger.trades.find((t) => t.status === 'open' && t.symbol === p.symbol)
    const held = sessions.indexOf(today) - sessions.indexOf(p.entry_session || p.entrySession)
    return {
      symbol: p.symbol,
      name: trade?.name || p.symbol,
      sector: sectorOf(p.symbol),
      qty: p.qty,
      entry_price: round(p.avg_entry_price, 4),
      current_price: round(p.current_price, 4),
      value: round(p.market_value, 2),
      pct_of_equity: round(p.market_value / account.equity, 4),
      unrealized_pl: round(p.unrealized_pl, 2),
      pnl_pct: round((p.current_price - p.avg_entry_price) / p.avg_entry_price, 4),
      stop_price: round(p.avg_entry_price * (1 - cfg.stop_loss_pct), 4),
      target_price: round(p.avg_entry_price * (1 + cfg.take_profit_pct), 4),
      entry_session: p.entry_session,
      held_trading_days: Number.isFinite(held) ? held + 1 : null,
      max_hold: cfg.exit_after_trading_days || cfg.max_hold_trading_days,
      exit_due_session: minDate(sessions[Math.max(0, sessions.indexOf(p.entry_session) + (cfg.exit_after_trading_days || cfg.max_hold_trading_days) - 1)] || null, cfg.pilot_end),
      sizing: trade?.sizing || null,
      reason_headline: trade?.reason?.headline || null,
      reason_url: trade?.reason?.url || null,
      reason_text: trade?.reason?.text || null,
    }
  })

  const state = {
    generated_at: nowIso(),
    mode,
    session: today,
    clock: clock ? { is_open: clock.is_open, next_open: clock.next_open, next_close: clock.next_close } : null,
    pilot: {
      start: cfg.pilot_start,
      end: cfg.pilot_end,
      day_number: dayNumber,
      days_total: sessions.filter((d) => d >= cfg.pilot_start && d <= cfg.pilot_end).length,
    },
    portfolio: {
      starting_equity: startingEquity,
      equity: round(account.equity, 2),
      cash: round(account.cash, 2),
      cash_pct: round(account.cash / account.equity, 4),
      invested: round(account.equity - account.cash, 2),
      total_pnl: round(account.equity - startingEquity, 2),
      return_pct: round((account.equity - startingEquity) / startingEquity, 5),
      day_pnl: dayPnl,
      open_positions: positionRows.length,
      positions: positionRows,
    },
    equity_curve: curve,
    daily_returns: perf.daily_returns,
    benchmark_curve: benchCurve,
    stats: s,
    trades: ledger.trades,
    sources: sources.map((src) => {
      const w = weights.sources?.[src.id] || {}
      return {
        id: src.id,
        name: src.name,
        category: src.category,
        trust_prior: src.trust_prior,
        weight: w.weight ?? 1,
        trades: w.trades || 0,
        wins: w.wins || 0,
        avg_excess: w.trades ? round((w.excess_sum || 0) / w.trades, 4) : null,
        status: (w.weight ?? 1) < 0.9 ? 'down-weighted' : (w.weight ?? 1) > 1.05 ? 'up-weighted' : 'neutral',
      }
    }),
    conditions: {
      trading_enabled: cfg.trading_enabled,
      max_position_pct: cfg.max_position_pct,
      min_cash_pct: cfg.min_cash_pct,
      max_open_positions: cfg.max_open_positions,
      max_hold_trading_days: cfg.max_hold_trading_days,
      exit_after_trading_days: cfg.exit_after_trading_days || cfg.max_hold_trading_days,
      max_new_positions_per_day: cfg.max_new_positions_per_day,
      min_confidence: cfg.min_confidence,
      stop_loss_pct: cfg.stop_loss_pct,
      take_profit_pct: cfg.take_profit_pct,
      excluded_symbols: cfg.excluded_symbols,
      allowed_sectors: cfg.allowed_sectors,
      version: cfg.version,
    },
    conditions_log: conditionsLog.slice(-20),
    cost,
    usage,
    emails,
    families: { count: cfg.families || 14, share_pct: round(1 / (cfg.families || 14), 6) },
    today: {
      events_scanned: events?.length || 0,
      decisions: decisions || [],
    },
    activity: (activity || []).slice(-40),
  }

  await writeJson(STATE(mode), state)
  // a rehearsal must never replace what the live dashboard shows
  if (mode === 'live') await writeJson('dashboard/data/state.json', state)
  return state
}
