import { z } from 'zod'
import { checkSchema, keySchema, orderSchema, priceSchema } from './validation.ts'

function schema(value: z.ZodType) {
  return z.toJSONSchema(value, { io: 'input' })
}
const json = (value: object) => ({ 'application/json': { schema: value } })
const body = (value: z.ZodType) => ({ required: true, content: json(schema(value)) })
const error = (description: string) => ({ description })
const id = { in: 'path', name: 'id', required: true, schema: { type: 'string', format: 'uuid' } }
const mode = z.enum(['mock', 'sandbox', 'production'])
const registration = z.object({
  id: z.uuid(), mode, domain: z.string(), asciiDomain: z.string(), years: z.int(), autoRenew: z.literal(false),
  quotedPrice: priceSchema, createdAt: z.iso.datetime(),
  status: z.enum(['registered', 'pending', 'unknown', 'rejected', 'simulated']),
  providerId: z.int().optional(), providerCode: z.int().optional(), expiresAt: z.string().optional()
})
const state = (description: string) => ({ description, content: json({ $ref: '#/components/schemas/Registration' }) })
const errors = { 400: error('Invalid input'), 401: error('Invalid API key'), 502: error('Provider unavailable') }

export const contract = {
  openapi: '3.1.0',
  info: { title: 'nic-cl-api', version: '0.1.0', description: 'Self-hosted .cl registration through Openprovider.' },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer' } },
    schemas: { Registration: schema(registration) }
  },
  security: [{ bearerAuth: [] }],
  paths: {
    '/health': { get: { security: [], responses: { 200: { description: 'Service is running' } } } },
    '/v1/domains/check': { post: {
      summary: 'Check a Unicode .cl domain and quote the selected term',
      requestBody: body(checkSchema),
      responses: { ...errors, 200: { description: 'Quote in the account currency', content: json(schema(z.object({
        mode, domain: z.string(), asciiDomain: z.string(), years: z.int(), available: z.boolean(), premium: z.boolean(), price: priceSchema.nullable()
      }))) } }
    } },
    '/v1/domains': { post: {
      summary: 'Submit one registration',
      description: 'Production requires confirmPurchase=true and expectedPrice matching the latest quote. Use the same key and payload on retry. No automatic renewal.',
      parameters: [{ in: 'header', name: 'Idempotency-Key', required: true, schema: schema(keySchema) }],
      requestBody: body(orderSchema),
      responses: {
        ...errors, 200: state('Replay'), 201: state('Registered or simulated'), 202: state('Pending or unknown'),
        403: error('Purchases disabled'), 409: error('Availability, price or order conflict'), 422: state('Rejected')
      }
    } },
    '/v1/registrations/{id}': { get: {
      summary: 'Read local registration state', parameters: [id],
      responses: { 200: state('Recorded status'), 401: errors[401], 404: error('Not found') }
    } },
    '/v1/registrations/{id}/refresh': { post: {
      summary: 'Reconcile an unresolved registration without resubmitting', parameters: [id],
      responses: { 200: state('Latest known status'), 401: errors[401], 404: error('Not found'), 502: errors[502] }
    } }
  }
}
