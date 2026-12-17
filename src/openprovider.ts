import { domainToUnicode } from 'node:url'
import { z } from 'zod'
import type { Outcome, Registrar } from './registrar.ts'

type Options = { mode: 'sandbox' | 'production', username: string, password: string }

const envelope = z.object({ code: z.int(), data: z.unknown().optional(), maintenance: z.boolean().optional() })
const loginData = z.object({ token: z.string().regex(/^[!-~]+$/) })
const pricing = z.object({
  is_premium: z.union([z.boolean(), z.literal(1), z.literal(0)]).optional(),
  premium: z.object({ price: z.object({ create: z.number().optional() }).nullish() }).nullish(),
  price: z.unknown().optional(),
})
const resellerPrice = z.object({
  reseller: z.object({ price: z.number().positive(), currency: z.string().regex(/^[A-Z]{3}$/) }),
})
const availability = z.object({
  results: z.tuple([pricing.extend({ domain: z.string(), status: z.enum(['free', 'active']) })]),
})
const registration = z.object({
  id: z.int().positive(),
  status: z.enum(['ACT', 'REQ', 'FAI']),
  expiration_date: z.string().nullish(),
})
const existing = registration.extend({
  domain: z.object({ name: z.string(), extension: z.string() }),
  comments: z.string().nullish(),
  is_deleted: z.boolean().optional(),
})

// Only definite input, authorization, balance or availability refusals release
// an order for retry. Unknown, internal or registry errors need reconciliation.
const rejections = new Set([
  80, 176, 177, 196, 221, 224, 226, 229, 231, 234, 244,
  300, 301, 302, 303, 304, 305, 306, 307, 309, 310, 311, 326, 346, 374, 375, 379, 501, 513,
])

function failure(): never {
  throw new Error('Openprovider request failed or could not be verified')
}

function read<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  return result.success ? result.data : failure()
}

function splitDomain(domain: string) {
  return { name: domain.slice(0, -3), extension: 'cl' }
}

function matches(actual: string, domain: string) {
  const normalized = actual.normalize('NFC').toLowerCase()
  return normalized === domain || normalized === domainToUnicode(domain)
}

function idn(domain: string) {
  return domain.startsWith('xn--') ? { additional_data: { idn_script: 'SPA' } } : {}
}

function isPremium(quote: z.infer<typeof pricing>) {
  return Boolean(quote.is_premium || quote.premium?.price?.create)
}

function outcome(data: z.infer<typeof registration>): Outcome {
  const statuses = { ACT: 'registered', REQ: 'pending', FAI: 'rejected' } as const
  const result: Outcome = { status: statuses[data.status], providerId: data.id }
  if (data.expiration_date && /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}Z?$/.test(data.expiration_date)) {
    result.expiresAt = data.expiration_date
  }
  return result
}

export function openprovider(options: Options, request = fetch): Registrar {
  const base = options.mode === 'production'
    ? 'https://api.openprovider.eu/v1'
    : 'https://api.sandbox.openprovider.nl/v1'
  let session: { token: Promise<string>, refreshAt: number } | undefined

  async function call(path: string, body?: object, token?: string) {
    try {
      const response = await request(base + path, {
        method: body ? 'POST' : 'GET',
        body: body ? JSON.stringify(body) : undefined,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(15_000),
      })
      if (response.status === 401 || response.status === 403) session = undefined
      const result = read(envelope, await response.json())
      if (result.code === 196) session = undefined
      if (result.maintenance || response.status >= 500 || (!response.ok && result.code === 0)) failure()
      return result
    } catch {
      // Transport and JSON errors can include credentials or provider data.
      return failure()
    }
  }

  async function login() {
    const { username, password } = options
    const result = await call('/auth/login', { username, password })
    if (result.code !== 0) failure()
    return read(loginData, result.data).token
  }

  async function authorized(path: string, body?: object) {
    if (!session || session.refreshAt <= Date.now()) {
      const token = login().catch(error => {
        session = undefined
        throw error
      })
      session = { token, refreshAt: Date.now() + 47 * 3600_000 }
    }
    return call(path, body, await session.token)
  }

  return {
    async check(domain, years) {
      const parts = splitDomain(domain)
      const check = await authorized('/domains/check', { domains: [parts], with_price: true, ...idn(domain) })
      if (check.code !== 0) failure()
      const [item] = read(availability, check.data).results
      if (!matches(item.domain, domain)) failure()
      const available = item.status === 'free'
      if (!available || isPremium(item)) return { available, premium: isPremium(item), price: null }

      let quote: z.infer<typeof pricing> = item
      if (years > 1 || !item.price) {
        const query = new URLSearchParams({
          'domain.name': parts.name, 'domain.extension': parts.extension, operation: 'create', period: String(years),
        })
        if (domain.startsWith('xn--')) query.set('additional_data.idn_script', 'SPA')
        const term = await authorized('/domains/prices?' + query)
        if (term.code !== 0) failure()
        quote = read(pricing, term.data)
      }
      if (isPremium(quote)) return { available, premium: true, price: null }
      const { price: amount, currency } = read(resellerPrice, quote.price).reseller
      return { available, premium: false, price: { amount, currency } }
    },

    async create(order, id) {
      const { code, data } = await authorized('/domains', {
        domain: splitDomain(order.domain),
        period: order.years,
        owner_handle: order.ownerHandle,
        admin_handle: order.adminHandle,
        tech_handle: order.techHandle,
        billing_handle: order.billingHandle,
        name_servers: order.nameservers.map((name, index) => ({ name, seq_nr: index + 1 })),
        comments: 'nic-cl-api:' + id,
        autorenew: 'off',
        ...idn(order.domain),
      })
      if (rejections.has(code)) return { status: 'rejected', providerCode: code }
      if (code !== 0) failure()
      return outcome(read(registration, data))
    },

    async lookup(domain, id, providerId) {
      const path = providerId === undefined
        ? '/domains?full_name=' + encodeURIComponent(domain)
        : '/domains/' + providerId
      const { code, data } = await authorized(path)
      if (code === 98 || code === 320) return null
      if (code !== 0) failure()
      const records = providerId === undefined
        ? read(z.object({ results: z.array(z.unknown()) }), data).results
        : [data]
      const found = records.flatMap(value => {
        const record = existing.safeParse(value).data
        if (!record || record.is_deleted) return []
        if (!matches(record.domain.name + '.' + record.domain.extension, domain)) return []
        const sameOrder = providerId === undefined
          ? record.comments === 'nic-cl-api:' + id
          : record.id === providerId
        return sameOrder ? [outcome(record)] : []
      })
      return found.length === 1 ? found[0] : null
    },
  }
}
