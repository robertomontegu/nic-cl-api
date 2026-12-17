import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { configFrom } from '../src/config.ts'
import type { Registrar, Quote, Outcome } from '../src/registrar.ts'

const apiKey = 'test-only-'.repeat(5)
const auth = { authorization: 'Bearer ' + apiKey }
const order = {
  domain: 'demo.cl', nameservers: ['ns1.example.org', 'ns2.example.org'],
  ownerHandle: 'XX000001-CL',
}
const price = { currency: 'USD', amount: 13.2 }
const quote = { available: true, premium: false, price }
const purchase = { ...order, confirmPurchase: true, expectedPrice: price }

function setup(t: TestContext, options: Record<string, string> = {}, overrides?: Partial<Registrar>) {
  const config = configFrom({
    API_KEY: apiKey, DATABASE_PATH: ':memory:',
    OPENPROVIDER_USERNAME: 'fake', OPENPROVIDER_PASSWORD: 'secret', ...options
  })
  const app = buildApp(config, overrides && {
    async check() { return quote },
    async create() { return { status: 'registered', providerId: 81 } },
    async lookup() { return null },
    ...overrides
  })
  t.after(async () => { await app.close() })
  return {
    app,
    check: (domain: string, years = 1) => app.inject({
      method: 'POST', url: '/v1/domains/check', headers: auth, payload: { domain, years }
    }),
    buy: (payload: object, key = 'order-key-123') => app.inject({
      method: 'POST', url: '/v1/domains', headers: { ...auth, 'idempotency-key': key }, payload
    }),
    read: (id: string) => app.inject({ url: '/v1/registrations/' + id, headers: auth }),
    refresh: (id: string) => app.inject({
      method: 'POST', url: '/v1/registrations/' + id + '/refresh', headers: auth
    })
  }
}

function db(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'nic-cl-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return join(path, 'data', 'domains.sqlite')
}

test('[CL-AC-001] protect all domain operations', async t => {
  const { app, buy } = setup(t)
  app.get('/fault', () => { throw Error('do not expose secrets') })
  const fault = await app.inject('/fault')
  assert.equal(fault.statusCode, 500)
  assert.doesNotMatch(fault.body, /secrets/)
  assert.equal((await app.inject('/health')).statusCode, 200)
  const docs = await app.inject('/openapi.json')
  assert.ok(docs.json().paths['/v1/domains'].post)
  assert.ok(!docs.body.includes(apiKey))
  for (const [method, url] of [
    ['POST', '/v1/domains/check'], ['POST', '/v1/domains'],
    ['GET', '/v1/registrations/bad'], ['POST', '/v1/registrations/bad/refresh']
  ] as const) {
    const r = await app.inject({ method, url, headers: { authorization: 'Bearer wrong' } })
    assert.equal(r.statusCode, 401)
    assert.doesNotMatch(r.body, /wrong/)
  }
  assert.equal((await app.inject({ method: 'POST', url: '/v1/domains', payload: order })).statusCode, 401)
  assert.equal((await buy(order, '')).statusCode, 400)
  const bad = await app.inject({ method: 'POST', url: '/v1/domains', headers: {
    ...auth, 'content-type': 'application/json' }, payload: '{"secret":' })
  assert.equal(bad.statusCode, 400)
  assert.doesNotMatch(bad.body, /secret/)
})

test('[CL-AC-002] fail closed on unsafe configuration', () => {
  const base = { API_KEY: apiKey }
  assert.equal(configFrom(base).mode, 'mock')
  for (const env of [{ API_KEY: 'short' }, { MODE: 'live' }, { PORT: '65536' },
    { MODE: 'sandbox' }, { ENABLE_PURCHASES: 'yes' },
    { MODE: 'production', OPENPROVIDER_USERNAME: 'u', OPENPROVIDER_PASSWORD: 'p', DATABASE_PATH: ':memory:' }
  ]) assert.throws(() => configFrom({ ...base, ...env }))
  assert.throws(() => configFrom({}), /API_KEY/)
})

test('[CL-AC-003] canonicalize and validate the order', async t => {
  const { check, buy } = setup(t, { MODE: 'sandbox' }, {
    async create(o) {
      assert.deepEqual(o, { ...order, domain: 'xn--niez-hqa.cl', years: 1,
        adminHandle: order.ownerHandle, techHandle: order.ownerHandle, billingHandle: order.ownerHandle })
      return { status: 'registered' }
    }
  })
  for (const domain of ['x.cl', 'www.demo.cl', 'demo.com', '-xx.cl', 'ab--c.cl',
    'ñ'.repeat(60) + '.cl', 'xn--niez-hqa.cl', 'ö.cl', 'foo-.cl', 'http://foo.cl', 'abc.cl/']) {
    assert.equal((await check(domain)).statusCode, 400, domain)
  }
  assert.equal((await check('a'.repeat(63) + '.cl', 10)).statusCode, 200)
  for (const patch of [
    { years: 0 }, { years: 11 }, { years: '1' }, { years: 1.1 }, { autorenew: true },
    { nameservers: ['x.org'] }, { nameservers: ['ns.example', 'NS.example'] },
    { nameservers: ['ns1.org', '127.0.0.1'] }, { ownerHandle: 'abc /xyz' },
    { ownerHandle: undefined }, { confirmPurchase: 'true' }
  ]) assert.equal((await buy({ ...order, ...patch })).statusCode, 400)
  const result = (await check('NIN\u0303EZ.CL')).json()
  assert.equal(result.domain, 'niñez.cl')
  assert.equal(result.asciiDomain, 'xn--niez-hqa.cl')
  const response = await buy({ ...order, domain: result.domain, nameservers: ['NS1.EXAMPLE.ORG', 'ns2.example.org'] })
  assert.equal(response.statusCode, 201)
  assert.equal(response.json().domain, 'niñez.cl')
  assert.equal(response.json().asciiDomain, 'xn--niez-hqa.cl')
})

test('[CL-AC-004] simulate quotes and orders without credentials', async t => {
  const { check, buy, read, refresh } = setup(t)
  assert.equal((await check('nic.cl')).json().available, false)
  assert.equal((await check(order.domain)).json().available, true)
  const r = await buy(order)
  assert.equal(r.statusCode, 201)
  assert.equal(r.json().mode, 'mock')
  assert.equal(r.json().status, 'simulated')
  assert.equal(r.json().autoRenew, false)
  assert.equal((await check(order.domain)).json().available, false)
  assert.deepEqual((await read(r.json().id)).json(), r.json())
  assert.deepEqual((await refresh(r.json().id)).json(), r.json())
  assert.equal((await read(crypto.randomUUID())).statusCode, 404)
  assert.equal((await refresh(crypto.randomUUID())).statusCode, 404)
})

test('[CL-AC-005] require a matching live quote and explicit consent', async t => {
  let calls = 0
  let value: Quote | null = quote
  const provider: Partial<Registrar> = {
    async check() { if (!value) throw Error('private message'); return value },
    async create() { calls++; return { status: 'registered', providerId: 31 } }
  }
  const live = { MODE: 'production', DATABASE_PATH: db(t) }
  const locked = setup(t, live, provider)
  assert.equal((await locked.buy(purchase)).statusCode, 403)
  const { buy, check } = setup(t, { ...live, ENABLE_PURCHASES: 'true' }, provider)
  for (const invalid of [order, { ...order, confirmPurchase: true }, { ...order, expectedPrice: price }]) {
    assert.equal((await buy(invalid)).statusCode, 400)
  }
  for (value of [ { ...quote, available: false }, { ...quote, premium: true },
    { ...quote, price: null }, { ...quote, price: { ...price, amount: 14 } },
    { ...quote, price: { ...price, currency: 'EUR' } } ]) {
    assert.equal((await buy(purchase)).statusCode, 409)
  }
  value = null
  for (const failure of [await buy(purchase), await check(order.domain)]) {
    assert.equal(failure.statusCode, 502)
    assert.doesNotMatch(failure.body, /private/)
  }
  assert.equal(calls, 0)
  value = quote
  assert.equal((await buy(purchase)).statusCode, 201)
  assert.equal(calls, 1)
})

test('[CL-AC-006] persist and serialize competing requests', async t => {
  const env = { DATABASE_PATH: db(t), MODE: 'sandbox' }
  let calls = 0
  const provider: Partial<Registrar> = {
    async create() {
      calls++
      await new Promise(resolve => setImmediate(resolve))
      return { status: 'registered', providerId: 91 }
    }
  }
  const first = setup(t, env, provider)
  const second = setup(t, env, provider)
  const results = await Promise.all([first.buy(order), second.buy(order), second.buy(order, 'other-key')])
  assert.equal(calls, 1)
  assert.equal(results[0].json().id, results[1].json().id)
  assert.equal(results[2].statusCode, 409)
  await first.app.close()
  await second.app.close()
  const again = setup(t, env, provider)
  const replay = await again.buy({ ...order, domain: 'DEMO.CL' })
  assert.equal(replay.json().id, results[0].json().id)
  assert.equal(replay.json().status, 'registered')
  assert.equal((await again.buy({ ...order, years: 3 })).statusCode, 409)
  assert.equal((await again.buy(order, 'second-key')).statusCode, 409)
  assert.equal(calls, 1)
  assert.equal((await setup(t, { ...env, MODE: 'mock' }).read(replay.json().id)).statusCode, 404)
  assert.equal((await setup(t, { ...env, OPENPROVIDER_USERNAME: 'other' }, provider).read(replay.json().id)).statusCode, 404)
})

test('[CL-AC-007] reconcile uncertain outcomes without resubmitting', async t => {
  let calls = 0
  let outcome: Outcome | null = null
  let fail = false
  const { buy, read, refresh } = setup(t, { MODE: 'sandbox' }, {
    async create() {
      calls++
      if (calls === 1) throw Error('private message')
      if (calls === 2) return { status: 'rejected', providerCode: 311 }
      return { status: 'pending', providerId: 92 }
    },
    async lookup() { if (fail) throw Error('hidden'); return outcome }
  })
  const r = await buy(order)
  assert.equal(r.statusCode, 202)
  assert.equal(r.json().status, 'unknown')
  assert.doesNotMatch(r.body, /private/)
  const id = r.json().id
  assert.equal((await buy(order)).json().id, id)
  assert.equal((await buy(order, 'different')).statusCode, 409)
  assert.equal((await refresh(id)).json().status, 'unknown')
  fail = true
  assert.equal((await refresh(id)).statusCode, 502)
  fail = false
  outcome = { status: 'registered', providerId: 88 }
  assert.equal((await refresh(id)).json().status, 'registered')
  assert.equal((await read(id)).json().providerId, 88)
  assert.equal(calls, 1)
  const next = { ...order, domain: 'otra.cl' }
  const rejected = await buy(next, 'other-123')
  assert.equal(rejected.statusCode, 422)
  assert.equal(rejected.json().providerCode, 311)
  assert.equal((await buy(next, 'other-123')).statusCode, 422)
  const pending = await buy(next, 'retry-123')
  assert.equal(pending.statusCode, 202)
  outcome = { status: 'registered', providerId: 92 }
  assert.equal((await refresh(pending.json().id)).json().status, 'registered')
  assert.equal(calls, 3)
})

test('[CL-AC-007] preserve success across overlapping status checks', async t => {
  const submitted = Promise.withResolvers<string>()
  const created = Promise.withResolvers<Outcome>()
  const { buy, refresh, read } = setup(t, { MODE: 'sandbox' }, {
    async create(_order, id) {
      submitted.resolve(id)
      return created.promise
    },
    async lookup() { return { status: 'pending', providerId: 48 } }
  })
  const request = buy(order).then(response => response.json())
  const id = await submitted.promise
  assert.equal((await refresh(id)).json().status, 'pending')
  created.resolve({ status: 'registered', providerId: 48 })
  assert.equal((await request).status, 'registered')
  assert.equal((await read(id)).json().status, 'registered')
})
