# Anchorline Capital — the news-driven pilot

An autonomous system that paper-trades US stocks. It reads company announcements,
regulator filings and market news, opens a position **only** when a specific news
event justifies it, writes that reason down with a link anyone can check, and closes
the position within three trading days. It runs with nobody watching, emails a report
before every US open, learns which news sources keep misleading it, and takes
condition changes by email.

Practice portfolio: **$100,000** of pretend money in an Alpaca **paper** account. No
real money is involved anywhere, and the code refuses to run against a live endpoint.

---

## The pilot's rules, and where each one lives in the code

| Rule from the brief | How it is enforced |
| --- | --- |
| Opens only on a specific news event | `src/lib/events.mjs` — an item becomes an event only if its **headline** matches a known event type and names a company in the universe. Anything else is not tradeable. |
| Every trade has a written, checkable reason | `src/lib/ledger.mjs` → `buildReason()`. Each trade stores the headline, the URL, the source, the event type, the confidence at entry, and the source's weight at entry. |
| Closed within three trading days | `max_hold_trading_days: 3` is the rule; the pilot's own `exit_after_trading_days: 2` exits a session earlier so a halt or half session cannot push a position past the rule. `src/lib/risk.mjs` → `dueExits()`. |
| No single stock above 10% of the portfolio | `sizePosition()` sizes at `max_position_pct` (9.5%) of equity, and `checkCaps()` re-checks every position and every order against the cap before submission. |
| Never runs out of cash | `min_cash_pct` (20%) is a hard floor: an order that would breach it is refused, not resized down silently. |
| At least 20 completed trades | Tracked on the dashboard (Karthik's "Completed trades" card). Pace levers: `max_new_positions_per_day`, `min_confidence`, universe size. |
| Learns which sources mislead it | `src/lib/sources.mjs` — every closed trade scores its source's return against the benchmark; the weight moves as an EWMA and multiplies the confidence of that source's future events. |
| Follows condition changes emailed during the week | `src/lib/conditions.mjs` + `src/lib/email.mjs`. Sender allowlist, three-layer parsing, range validation, audit log, confirmation reply. |
| Daily report before each US open | `src/lib/report.mjs`, sent by the pre-open cycle to `squad_1@pg27.mesaschool.co`. A quiet day still gets a report, with the reason nothing was done. |
| Dashboard with three views | `dashboard/index.html` — Karthik (everything, including running cost), one family's share, Anand's summary. |
| Runs without anyone pressing a button | `.github/workflows/pilot.yml` — cron at 19:15 IST (pre-open), three intraday checks, and 02:45 IST (after the close). |

## How a cycle works

```
                 ┌──────────────────────────────────────────────────────────────┐
   cron ────────►│  src/cycle.mjs  (one process, one mode per run)              │
                 └──────┬───────────────────────────────────────────────────────┘
   1. inbox            │  read IMAP for squad_1@… → parse condition change → apply → reply
   2. perceive         │  21 news feeds (SEC EDGAR, newswires, FDA, Fed, aggregators)
   3. reason           │  headline → event type, direction, subject company, confidence
   4. decide           │  confidence gate → risk caps → position size
   5. act              │  Alpaca paper order (market, day)  ·  or simulated fill in dry run
   6. reflect          │  exits due (hold limit, stop-loss, take-profit) → source weights
   7. record           │  data/trades.json, data/state.json → dashboard/data/state.json
   8. report           │  compose and email the evening report
```

Every step writes down what it decided, including the trades it declined and why. The
dashboard's "what the system did in the last cycle" table is that record, not a
reconstruction.

### Choosing an event

* **Subject first.** `findSubject()` takes the first company a headline names. A story
  about Rocket Lab never becomes a Lockheed trade.
* **Headline, not body.** The event pattern must appear in the headline, because the
  headline is the written reason. A guidance line buried in the third paragraph of
  someone else's story is not a reason.
* **The target side of a deal only.** `mergerRole()` decides whether the named company
  is the buyer or the one being bought. Buyers often fall on the premium; targets rise.
* **Confidence** combines event type weight, source trust prior, source learned weight,
  freshness and corroboration. Below `min_confidence` the system passes, and says so.

### Learning about sources

A closed trade is scored on its return *relative to the benchmark*, squashed to
`[-1, 1]` and folded into a per-source EWMA (`alpha = 0.3`). The source's weight is
`1 + 0.45 × ewma`, clamped to `[source_weight_floor, 1.35]`. Weight multiplies the
confidence of that source's future events, so a source that keeps producing bad trades
needs a much stronger story to get a trade through the gate. The dashboard shows the
weights, the good-call count and the average excess return per source.

### Condition changes by email

Any message from an allowlisted address (`squad_1@pg27.mesaschool.co`) is interpreted in
three layers:

1. a JSON block, if the sender wrote one;
2. an English grammar covering position caps, cash floors, holding periods, position
   counts, confidence thresholds, stop-loss, take-profit, pauses, resumes, symbol
   exclusions, sector and event-type restrictions, plus "from tomorrow" timing;
3. optionally, an LLM interpreter (Gemini) for phrasing the grammar does not cover.

Every change is validated against a schema with ranges (`src/lib/config.mjs`), written
to `config/pilot.json`, and appended to `config/conditions-log.jsonl` with the email it
came from and the sentence that justified it. The system replies confirming exactly what
changed, and the dashboard shows the log. A change it cannot parse changes nothing, and
the reply asks for the condition in plain words. Messages from any other sender are
recorded as ignored.

## Running it

```bash
npm install
cp .env.example .env      # fill in Alpaca paper keys and the email credentials
node src/cycle.mjs --mode=preopen --send-report
node src/cycle.mjs --mode=intraday
node src/cycle.mjs --mode=close
```

Rehearse with no account at all — real news, real prices, simulated fills:

```bash
node src/cycle.mjs --mode=all --dry-run
```

Look at the dashboard locally:

```bash
node scripts/serve.mjs            # http://localhost:4173
node --test test/*.test.mjs       # 18 tests over the rules, the parser and the events
```

### Environment

| Variable | Purpose |
| --- | --- |
| `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY` | Alpaca **paper** key pair. `ALPACA_BASE_URL` must stay `paper-api.alpaca.markets`; the client throws otherwise. |
| `SMTP_*`, `IMAP_*`, `PILOT_FROM` | Gmail (or any SMTP/IMAP host) for the daily report and for reading condition changes. |
| `GOOGLE_API_KEY` | Optional. Enables the LLM interpreter for unusual condition-change phrasing. |
| `STATE_URL` | Optional. Points the dashboard at a different `state.json` if it is hosted away from the repo. |

## Deploying

The pilot is designed to run on GitHub Actions, which is the only scheduler it needs and
costs nothing on a public repo:

1. Push this repository (public).
2. Add repository secrets: `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `SMTP_USER`,
   `SMTP_PASS`, and optionally `GOOGLE_API_KEY`.
3. `.github/workflows/pilot.yml` runs the cycles on cron and commits the state files back
   to the repo.
4. Turn on GitHub Pages for the repository (root, or `/dashboard`), which serves the
   dashboard; the page reads `data/state.json` from the same origin.

No server, database or long-running process is needed: every cycle is a fresh process that
reads its state from the repo and writes it back.

### Vercel instead of (or as well as) Pages

The dashboard is a plain static site: `dashboard/index.html` plus `dashboard/data/state.json`,
no build step. To host it on Vercel, import the repository and set **Root Directory** to
`dashboard`, framework preset **Other**, with the build command and output directory left empty.
Every push then redeploys it. If the project is not connected to the repo, create a deploy hook
in the Vercel project and store its URL as the `VERCEL_DEPLOY_HOOK` secret; the workflow calls it
after each cycle so the hosted copy is never more than one cycle behind.

## Why not Google ADK (the course's named framework)

The course names Google ADK, and this build deliberately does not use it for the trading
decision. The honest reasons:

* **ADK is an LLM-agent framework.** An `LlmAgent` needs a Gemini (or Vertex) key and
  makes a paid model call per decision. Nothing in the brief provides one, and the
  submit form asks for a broker key pair, not a model key.
* **Auditability is the graded property.** The committee must be able to read why each
  trade happened. A deterministic policy that produces the same decision from the same
  news, and records the exact rule and source, is easier to defend than a model's prose.
  The one place an LLM helps (free-form email instructions) is wired as an optional
  interpreter that still returns a validated patch.
* **Risk of silent failure.** A trading loop that dies because a model call timed out at
  02:00 IST is worse than one that runs on rules.

The architecture is ADK-shaped anyway: perceive → reason → decide → act → reflect, with a
typed tool surface (`news`, `broker`, `risk`, `ledger`, `email`) and a state record
between steps. Swapping in ADK is a wrapper, not a rewrite:

```js
import { LlmAgent, FunctionTool } from '@google/adk'

const analyst = new LlmAgent({
  name: 'anchorline_analyst',
  model: 'gemini-2.5-flash',
  instruction: 'You are given scored news events. Return only events you would trade, with one sentence of reasoning each. Never invent an event or a ticker.',
  tools: [new FunctionTool({ name: 'get_events', description: 'Scored events for this session', fn: getScoredEvents })],
})
```

The decision that reaches the broker would still pass through `sizePosition()` and
`checkCaps()`, so an LLM can only ever choose among candidates that already satisfy the
pilot's rules.

## Layout

```
config/        pilot conditions (edited by email), source registry, cost model
src/cycle.mjs  the whole loop, one mode per invocation
src/lib/       alpaca, prices, news, events, risk, ledger, sources, conditions, email, report, state, cost
dashboard/     the three-view dashboard (static, reads data/state.json)
data/          state, ledger, source weights, activity log (committed so the dashboard is live)
test/          node:test suites for the rules, the parser and the event pipeline
```

## What this build does not do

* **No shorting.** The pilot is long-only. A negative event is logged and skipped, because
  a short can lose more than the position is worth, and the committee's stated fear is one
  bad decision wiping out the portfolio.
* **No intraday bars or technicals.** Decisions come from news, as the brief specifies.
* **No options, no fractional shares, no extended-hours trading.**
* **Prices in a dry run come from Yahoo's public chart endpoint**, not Alpaca; in live mode
  everything comes from the same Alpaca feed the orders execute against.

Nothing here is investment advice.
