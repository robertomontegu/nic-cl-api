// Run against a local mock instance only. The request contains no purchase approval.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

const base = 'http://127.0.0.1:' + (process.env.HOST_PORT || 3000)
assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(process.env.MODE, 'mock')
const domain = 'prueba-' + randomUUID() + '.cl'
const headers = { Authorization: 'Bearer ' + process.env.API_KEY, 'Content-Type': 'application/json' }
const post = (path, body, extra) => fetch(base + path, {
  method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body), redirect: 'error'
})

const check = async () => (await post('/v1/domains/check', { domain })).json()
const before = await check()
assert.equal(before.mode, 'mock')
assert.equal(before.available, true)
const place = () => post('/v1/domains', {
  domain, ownerHandle: 'XX000001-CL', nameservers: ['ns1.example.org', 'ns2.example.org']
}, { 'Idempotency-Key': domain })
const response = await place()
assert.equal(response.status, 201)
const record = await response.json()
assert.equal(record.status, 'simulated')
assert.equal((await check()).available, false)
assert.deepEqual(await (await place()).json(), record)
const status = await fetch(base + '/v1/registrations/' + record.id, { headers, redirect: 'error' })
assert.deepEqual(await status.json(), record)
console.log('[CL-AC-004] local HTTP simulation passed', record.id)
