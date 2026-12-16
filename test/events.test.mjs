import test from 'node:test'
import assert from 'node:assert/strict'
import { classify, buildEvents, mergerRole } from '../src/lib/events.mjs'
import { findSubject } from '../src/lib/universe.mjs'

const cfg = { allowed_event_types: [], excluded_symbols: [], allowed_sectors: [], min_confidence: 0.5 }

test('the subject of a headline is the company it names first', () => {
  assert.equal(findSubject('Rocket Lab (NASDAQ: RKLB) Wins Lockheed Missile Defense Contract')?.ticker, 'RKLB')
  assert.equal(findSubject('Expro to acquire Baker Hughes subsea businesses')?.ticker, 'BKR')
  assert.equal(findSubject('Costco profit beats estimates')?.ticker, 'COST')
  assert.equal(findSubject('Weekly market recap: stocks fall'), null)
})

test('a headline about a company outside the universe is not traded', () => {
  const events = buildEvents(
    [{ id: 'x', title: 'Rocket Lab (NASDAQ: RKLB) Wins Lockheed Missile Defense Contract', summary: '', url: 'https://example.com/a', published_at: new Date().toISOString(), sources: ['google-news-contract'] }],
    { sources: [{ id: 'google-news-contract', name: 'GN', category: 'aggregator', trust_prior: 0.6 }], weights: {}, cfg, quotes: {} },
  )
  assert.equal(events.length, 0)
})

test('the pilot only takes the target side of a deal', () => {
  assert.equal(mergerRole('Acme Holdings to acquire Qualcomm for $100 billion', 'QCOM'), 'target')
  assert.equal(mergerRole('Amazon agrees to acquire Decart AI software', 'AMZN'), 'acquirer')
  const items = [
    { id: 'a', title: 'Amazon agrees to acquire Decart AI software', summary: '', url: 'u1', published_at: new Date().toISOString(), sources: ['s'] },
    { id: 'b', title: 'Acme Holdings to acquire Qualcomm for $100 billion', summary: '', url: 'u2', published_at: new Date().toISOString(), sources: ['s'] },
  ]
  const events = buildEvents(items, { sources: [{ id: 's', name: 'S', category: 'newswire', trust_prior: 0.8 }], weights: {}, cfg, quotes: {} })
  assert.deepEqual(events.map((e) => e.symbol), ['QCOM'])
})

test('the three weak triggers from 14 Dec are no longer trades', () => {
  // a customer buying jets, a business unit being sold, and a weekly recap of old news
  assert.equal(mergerRole("Uzbekistan's My Freighter signs deal to acquire five Boeing 777-8F cargo jets", 'BA'), null)
  assert.equal(mergerRole('Expro to acquire Baker Hughes’ subsea and flexibles businesses', 'BKR'), null)
  assert.equal(classify({ title: 'Weekly Recap: Dell adds $25 billion buyback and revenue reaches record $54.9 billion' }), null)
  assert.equal(classify({ title: 'Dell announces $25 billion buyback' })?.event_type, 'buyback')
})

test('every tradeable event carries a checkable reason', () => {
  const items = [{ id: 'c', title: 'Boston Scientific (NYSE:BSX) Wins FDA Approval for SEISMIC', summary: '', url: 'https://example.com/bsx', published_at: new Date().toISOString(), sources: ['s'] }]
  const [ev] = buildEvents(items, { sources: [{ id: 's', name: 'PR Newswire', category: 'newswire', trust_prior: 0.8 }], weights: {}, cfg, quotes: {} })
  assert.equal(ev.symbol, 'BSX')
  assert.equal(ev.event_type, 'fda_approval')
  assert.ok(ev.url.startsWith('https://'))
  assert.ok(ev.confidence > 0.5)
})

test('a source that keeps misleading counts for less', () => {
  const items = [{ id: 'd', title: 'Costco profit beats estimates', summary: '', url: 'u', published_at: new Date().toISOString(), sources: ['s'] }]
  const good = buildEvents(items, { sources: [{ id: 's', name: 'S', category: 'newswire', trust_prior: 0.8 }], weights: { s: { weight: 1.2 } }, cfg, quotes: {} })
  const bad = buildEvents(items, { sources: [{ id: 's', name: 'S', category: 'newswire', trust_prior: 0.8 }], weights: { s: { weight: 0.5 } }, cfg, quotes: {} })
  assert.ok(good[0].confidence > bad[0].confidence)
})

test('classifier needs the event in the headline', () => {
  assert.equal(classify({ title: 'Apple beats estimates', summary: '' })?.event_type, 'earnings_surprise')
  assert.equal(classify({ title: 'Apple announces new phone', summary: 'the company also said it would raise guidance' }), null)
})

test('a phrase about an industry never resolves to a company (WM, 15 Dec)', () => {
  assert.equal(findSubject('Geocycle to acquire Polish waste management company Feniks'), null)
  assert.equal(findSubject('Geocycle To Acquire Polish Waste Management Company Feniks'), null)
  assert.equal(findSubject('Waste Management, Inc. to acquire regional hauler for $1.2 billion')?.ticker, 'WM')
  assert.equal(findSubject('Waste Management Reports Record Quarterly Profit')?.ticker, 'WM')
  assert.equal(findSubject('The Coca-Cola Company Reports Record Profit')?.ticker, 'KO')
})

test('brand-style names such as eBay match, and a Title Case descriptor still does not', () => {
  assert.equal(findSubject('eBay Inc. reports record sales')?.ticker, 'EBAY')
  assert.equal(findSubject('Geocycle To Acquire Polish Waste Management Company Feniks'), null)
})
