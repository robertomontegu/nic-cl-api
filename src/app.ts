import { timingSafeEqual } from 'node:crypto'
import { domainToUnicode } from 'node:url'
import Fastify, { type FastifyReply } from 'fastify'
import type { Config } from './config.ts'
import { openprovider } from './openprovider.ts'
import type { Order, Quote, Registrar } from './registrar.ts'
import { digest, openStore, type Registration } from './store.ts'
import { checkSchema, keySchema, orderSchema } from './validation.ts'
import { contract } from './contract.ts'

function publicResult<T extends { domain: string }>(record: T) {
  return { ...record, domain: domainToUnicode(record.domain), asciiDomain: record.domain }
}

function respond(reply: FastifyReply, record: Registration, replay = false) {
  const status = record.status === 'pending' || record.status === 'unknown' ? 202
    : record.status === 'rejected' ? 422 : replay ? 200 : 201
  return reply.code(status).header('Location', '/v1/registrations/' + record.id).send(publicResult(record))
}

export function buildApp(config: Config, transport?: Registrar) {
  const app = Fastify({ bodyLimit: 16384, requestTimeout: 15000 })
  const store = openStore(config)
  const { mode } = config
  const provider = mode === 'mock' ? null : transport ?? openprovider({ ...config, mode })
  const token = Buffer.from('Bearer ' + config.apiKey)
  app.addHook('onClose', async () => { store.close() })
  app.setErrorHandler((error, _request, reply) => {
    const code = (error as { statusCode?: number }).statusCode ?? 500
    if (code >= 400 && code < 500) return reply.code(code).send({ error: 'invalid_request' })
    return reply.code(500).send({ error: 'internal_error' })
  })
  app.get('/health', async () => ({ status: 'ok' }))
  app.get('/openapi.json', async () => contract)

  async function quote(domain: string, years: number): Promise<Quote> {
    if (provider) return provider.check(domain, years)
    const available = domain !== 'nic.cl' && !store.findActive(domain)
    return { available, premium: false, price: available ? { amount: years, currency: 'USD' } : null }
  }

  app.register(async api => {
    api.addHook('onRequest', async (req, reply) => {
      reply.header('Cache-Control', 'no-store')
      const supplied = Buffer.from(req.headers.authorization ?? '')
      if (supplied.length !== token.length || !timingSafeEqual(supplied, token)) {
        return reply.code(401).header('WWW-Authenticate', 'Bearer').send({ error: 'unauthorized' })
      }
    })

    api.post('/domains/check', async (req, reply) => {
      const input = checkSchema.safeParse(req.body)
      if (!input.success) return reply.code(400).send({ error: 'invalid_request', fields: input.error.issues.map(i => i.path) })
      const { domain, years } = input.data
      try {
        return publicResult({ mode, domain, years, ...await quote(domain, years) })
      } catch {
        return reply.code(502).send({ error: 'quote_failed' })
      }
    })

    api.post('/domains', async (req, reply) => {
      const key = keySchema.safeParse(req.headers['idempotency-key'])
      if (!key.success) return reply.code(400).send({ error: 'invalid_idempotency_key' })
      const input = orderSchema.safeParse(req.body)
      if (!input.success) return reply.code(400).send({ error: 'invalid_request', fields: input.error.issues.map(i => i.path) })
      const { confirmPurchase, expectedPrice, ownerHandle, adminHandle, techHandle, billingHandle, ...details } = input.data
      const order: Order = {
        ...details, ownerHandle, adminHandle: adminHandle ?? ownerHandle,
        techHandle: techHandle ?? ownerHandle, billingHandle: billingHandle ?? ownerHandle
      }
      const fingerprint = digest([order, confirmPurchase, expectedPrice])
      function previous() {
        const match = store.existing(order.domain, key.data!, fingerprint)
        if (match?.replay) return respond(reply, match.replay, true)
        if (match) return reply.code(409).send(match)
      }
      const found = previous()
      if (found) return found
      if (mode === 'production') {
        if (!config.enablePurchases) return reply.code(403).send({ error: 'purchases_disabled' })
        if (!confirmPurchase || !expectedPrice) return reply.code(400).send({ error: 'purchase_confirmation_required' })
      }
      let current: Quote
      try {
        current = await quote(order.domain, order.years)
      } catch {
        return reply.code(502).send({ error: 'quote_failed' })
      }
      const concurrent = previous()
      if (concurrent) return concurrent
      if (!current.available) return reply.code(409).send({ error: 'unavailable' })
      if (current.premium) return reply.code(409).send({ error: 'premium_unsupported' })
      const price = current.price
      if (!price) return reply.code(409).send({ error: 'no_price' })
      if (expectedPrice && (expectedPrice.amount !== price.amount || expectedPrice.currency !== price.currency)) {
        return reply.code(409).send({ error: 'price_changed', price })
      }

      const record = store.reserve(order, price, key.data, fingerprint)
      if (!record) return previous() ?? reply.code(409).send({ error: 'concurrent_order' })
      if (!provider) return respond(reply, record)
      let result
      try {
        result = await provider.create(order, record.id)
      } catch {
        return respond(reply, record)
      }
      return respond(reply, store.finish(record, result))
    })

    api.get<{ Params: { id: string } }>('/registrations/:id', async (req, reply) => {
      const record = store.read(req.params.id)
      return record ? publicResult(record) : reply.code(404).send({ error: 'not_found' })
    })

    api.post<{ Params: { id: string } }>('/registrations/:id/refresh', async (req, reply) => {
      const record = store.read(req.params.id)
      if (!record) return reply.code(404).send({ error: 'not_found' })
      if (!provider || (record.status !== 'unknown' && record.status !== 'pending')) return publicResult(record)
      let result
      try {
        result = await provider.lookup(record.domain, record.id, record.status === 'pending' ? record.providerId : undefined)
      } catch {
        return reply.code(502).send({ error: 'lookup_failed' })
      }
      return publicResult(result ? store.finish(record, result) : record)
    })
  }, { prefix: '/v1' })
  return app
}
