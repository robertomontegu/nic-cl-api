import assert from 'node:assert/strict'
import test from 'node:test'
import { openprovider } from '../src/openprovider.ts'

const domain = 'ejemplo.cl'
const id = 'test-registration'
const order = {
  domain, years: 2, nameservers: ['ns1.example.net', 'ns2.example.net'],
  ownerHandle: 'owner', adminHandle: 'admin', techHandle: 'tech', billingHandle: 'billing',
}
const name = { name: 'ejemplo', extension: 'cl' }
const login = { code: 0, data: { token: 'fixture-token' } }
const price = { product: { currency: 'EUR', price: 9 }, reseller: { currency: 'USD', price: 12.5 } }
const free = { domain, status: 'free', is_premium: false, price }
const record = { id: 45, status: 'ACT', domain: name, comments: 'nic-cl-api:' + id }
const results = (...items: unknown[]) => ({ code: 0, data: { results: items } })

function fixture(replies: unknown[], mode: 'sandbox' | 'production' = 'sandbox') {
  const calls: Request[] = []
  const client = openprovider({ mode, username: 'test', password: 'fixture-password' }, async (url, init) => {
    calls.push(new Request(url, init))
    const next = replies.shift()
    if (next instanceof Error) throw next
    return next instanceof Response ? next : Response.json(next)
  })
  return { calls, client }
}

test('[OP-AC-001] isolates logins, shares tokens and expires them', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { client, calls } = fixture([login, results(free), results(free), login, results(free)])
  await Promise.all([client.check(domain, 1), client.check(domain, 1)])
  assert.equal(calls.length, 3)
  assert.equal(calls[0].url, 'https://api.sandbox.openprovider.nl/v1/auth/login')
  assert.deepEqual(await calls[0].json(), { username: 'test', password: 'fixture-password' })
  assert.equal(calls[0].headers.has('Authorization'), false)
  for (const call of calls) {
    assert.equal(call.redirect, 'error')
    assert.equal(call.method, 'POST')
    assert.equal(call.headers.get('Content-Type'), 'application/json')
  }
  assert.equal(calls[1].headers.get('Authorization'), 'Bearer fixture-token')
  now += 48 * 3600_000
  await client.check(domain, 1)
  assert.equal(calls[3].url, calls[0].url)
  const live = fixture([login, results(free)], 'production')
  await live.client.check(domain, 1)
  assert.equal(live.calls[0].url, 'https://api.openprovider.eu/v1/auth/login')
})

test('[OP-AC-001] clears invalid sessions without leaking credentials', async () => {
  for (const failure of [{ code: 196 }, new Response('not authorized', { status: 401 })]) {
    const { client, calls } = fixture([login, failure, login, results(free)])
    await assert.rejects(client.check(domain, 1))
    await client.check(domain, 1)
    assert.equal(calls[2].url, calls[0].url)
  }
  for (const failure of [{ code: 196, desc: 'fixture-password' }, { code: 0, data: { token: 'bad\ntoken' } },
    new Error('fixture-password'), new Response('fixture-password')]) {
    const { client, calls } = fixture([failure, login, results(free)])
    await assert.rejects(client.check(domain, 1), { message: /^(?!.*fixture-password).*Openprovider/ })
    assert.equal(calls.length, 1)
    await client.check(domain, 1)
  }
})

test('[OP-AC-002] verifies the requested domain and reseller price', async () => {
  const { client, calls } = fixture([login, results(free), results({ domain, status: 'active' })])
  assert.deepEqual(await client.check(domain, 1), {
    available: true, premium: false, price: { amount: 12.5, currency: 'USD' },
  })
  assert.equal(calls[1].url, 'https://api.sandbox.openprovider.nl/v1/domains/check')
  assert.deepEqual(await calls[1].json(), { domains: [name], with_price: true })
  const taken = { available: false, premium: false, price: null }
  assert.deepEqual(await client.check(domain, 3), taken)
  const active = results({ domain, status: 'active', price: {} })
  assert.deepEqual(await fixture([login, active]).client.check(domain, 1), taken)
  assert.equal(calls.length, 3)

  for (const failure of [results(), results(free, free), results({ ...free, domain: 'otro.cl' }),
    results({ ...free, status: 'unknown' }), results({ ...free, is_premium: 'false' }),
    results({ ...free, price: { reseller: { price: -1, currency: 'USD' } } }),
    results({ ...free, price: { reseller: { price: 12, currency: 'XXX-1' } } }),
    { code: 196, data: { results: [free] } }]) {
    await assert.rejects(fixture([login, failure]).client.check(domain, 1))
  }
})

test('[OP-AC-002] quotes the requested term and declines premiums', async () => {
  const term = { code: 0, data: { is_premium: false, price: { reseller: { currency: 'USD', price: 30 } } } }
  const { client, calls } = fixture([login, results({ ...free, domain: 'árbol.cl' }), term,
    results({ ...free, price: undefined }), term, results({ ...free, is_premium: 1 }),
    results(free), { code: 0, data: { is_premium: true } }])
  const quote = { available: true, premium: false, price: { amount: 30, currency: 'USD' } }
  assert.deepEqual(await client.check('xn--rbol-4na.cl', 3), quote)
  assert.deepEqual(await calls[1].json(), {
    domains: [{ name: 'xn--rbol-4na', extension: 'cl' }], with_price: true, additional_data: { idn_script: 'SPA' },
  })
  assert.equal(calls[2].method, 'GET')
  const url = new URL(calls[2].url)
  assert.equal(url.pathname, '/v1/domains/prices')
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    'domain.name': 'xn--rbol-4na', 'domain.extension': 'cl', operation: 'create', period: '3',
    'additional_data.idn_script': 'SPA',
  })
  assert.deepEqual(await client.check(domain, 1), quote)
  const premium = { available: true, premium: true, price: null }
  assert.deepEqual(await client.check(domain, 1), premium)
  assert.deepEqual(await client.check(domain, 2), premium)
  const protectedName = results({ ...free, is_premium: undefined, premium: { price: { create: 500 } } })
  assert.deepEqual(await fixture([login, protectedName]).client.check(domain, 1), premium)
  await assert.rejects(fixture([login, results(free), { code: 99 }]).client.check(domain, 2))
  await assert.rejects(fixture([login, results(free), { code: 0, data: {} }]).client.check(domain, 2))
})

test('[OP-AC-003] sends a single order with no renewal or premium consent', async () => {
  const expiration = '2029-01-01 12:00:00'
  const { client, calls } = fixture([login, { code: 0, data: {
    id: 45, status: 'ACT', auth_code: 'private', expiration_date: expiration,
  } }, { code: 0, data: { status: 'REQ', id: 46 } }])
  assert.deepEqual(await client.create(order, id), { status: 'registered', providerId: 45, expiresAt: expiration })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].url, 'https://api.sandbox.openprovider.nl/v1/domains')
  assert.equal(calls[1].method, 'POST')
  assert.deepEqual(await calls[1].json(), {
    domain: name, period: 2, owner_handle: 'owner', admin_handle: 'admin', tech_handle: 'tech',
    billing_handle: 'billing', comments: 'nic-cl-api:' + id, autorenew: 'off',
    name_servers: [{ name: 'ns1.example.net', seq_nr: 1 }, { name: 'ns2.example.net', seq_nr: 2 }],
  })
  assert.deepEqual(await client.create({ ...order, domain: 'xn--rbol-4na.cl' }, 'other'), {
    status: 'pending', providerId: 46,
  })
  assert.deepEqual((await calls[2].json()).additional_data, { idn_script: 'SPA' })
})

test('[OP-AC-003] separates explicit rejections from uncertain outcomes', async () => {
  for (const code of [310, 311, 379]) {
    const { client } = fixture([login, Response.json({ code, desc: 'private' }, { status: 400 })])
    assert.deepEqual(await client.create(order, id), { status: 'rejected', providerCode: code })
  }
  for (const failure of [new Error('private'), new Response('private'), { code: 199, desc: 'private' },
    Response.json({ code: 311 }, { status: 503 }), Response.json({ code: 0, data: record }, { status: 400 }),
    { code: 0, maintenance: true }, { code: 0, data: { status: 'ACT' } },
    { code: 0, data: { status: 'UNK', id: 45 } }, { code: 0, data: { status: 'ACT', id: 0 } }]) {
    const { client, calls } = fixture([login, failure])
    await assert.rejects(client.create(order, id), { message: /^(?!.*private).*Openprovider/ })
    assert.equal(calls.length, 2)
  }
})

test('[OP-AC-004] reconciles by provider ID and exact domain', async () => {
  const { client, calls } = fixture([login, { code: 0, data: { ...record, comments: undefined } },
    { code: 0, data: { ...record, status: 'FAI' } }])
  assert.deepEqual(await client.lookup(domain, id, 45), { status: 'registered', providerId: 45 })
  assert.equal(calls[1].url, 'https://api.sandbox.openprovider.nl/v1/domains/45')
  assert.equal(calls[1].method, 'GET')
  assert.deepEqual(await client.lookup(domain, id, 45), { status: 'rejected', providerId: 45 })
  for (const data of [{ ...record, id: 46 }, { ...record, is_deleted: true },
    { ...record, domain: { name: 'otro', extension: 'cl' } }, { ...record, status: 'UNK' }, {}]) {
    assert.equal(await fixture([login, { code: 0, data }]).client.lookup(domain, id, 45), null)
  }
  for (const code of [98, 320]) {
    assert.equal(await fixture([login, { code }]).client.lookup(domain, id, 45), null)
  }
  await assert.rejects(fixture([login, { code: 196 }]).client.lookup(domain, id, 45))
})

test('[OP-AC-004] requires one matching order comment without a provider ID', async () => {
  const { client, calls } = fixture([login, results({ ...record, status: 'REQ' })])
  assert.deepEqual(await client.lookup(domain, id), { status: 'pending', providerId: 45 })
  assert.equal(calls[1].url, 'https://api.sandbox.openprovider.nl/v1/domains?full_name=ejemplo.cl')
  assert.equal(calls[1].method, 'GET')
  for (const data of [results(), results(record, record), results({ ...record, comments: undefined }),
    results({ ...record, comments: record.comments + '-1' }),
    results({ ...record, domain: { ...name, extension: 'com' } })]) {
    assert.equal(await fixture([login, data]).client.lookup(domain, id), null)
  }
})
