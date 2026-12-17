import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'

test('[CL-AC-002] start and stop an isolated HTTP server', { timeout: 10_000 }, async t => {
  const token = randomBytes(32).toString('hex')
  const child = spawn(process.execPath, ['src/server.ts'], {
    env: { API_KEY: token, DATABASE_PATH: ':memory:', PORT: '0',
      NODE_V8_COVERAGE: process.env.NODE_V8_COVERAGE },
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  t.after(() => { if (!child.killed) child.kill() })
  const exited = once(child, 'exit')
  const stdout = createInterface({ input: child.stdout })
  const [line] = await Promise.race([once(stdout, 'line'), exited])
  assert.match(line, /^nic-cl-api mock http:\/\/127\.0\.0\.1:\d+$/)
  const url = line.split(' ')[2] + '/v1/domains/check'
  const response = await fetch(url, {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ domain: 'nic.cl' })
  })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).available, false)
  child.kill('SIGTERM')
  assert.deepEqual(await exited, [0, null])
})
