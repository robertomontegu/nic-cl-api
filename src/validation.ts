import { domainToASCII } from 'node:url'
import { z } from 'zod'

// Validate the user's label before IDNA conversion. URL parsing alone can
// silently drop a path, fold disallowed symbols or interpret a numeric IP.
const domain = z.string().max(132).normalize('NFC').toLowerCase()
  .regex(/^[a-z0-9áéíóúüñ-]{2,63}\.cl$/)
  .refine(name => !name.startsWith('-') && !name.endsWith('-.cl') && name.slice(2, 4) !== '--')
  .transform(domainToASCII)
  .refine(name => name.endsWith('.cl') && name.length <= 66)

const host = z.string().max(253).toLowerCase()
  .refine(name => {
    const labels = name.split('.')
    return labels.length > 1 && /[a-z]/.test(labels.at(-1)!)
      && labels.every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
  })

const handle = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,62}$/)
export const keySchema = z.string().regex(/^[a-zA-Z0-9._:-]{8,128}$/)
export const priceSchema = z.strictObject({
  amount: z.number().positive(),
  currency: z.string().regex(/^[A-Z]{3}$/)
})
export const checkSchema = z.strictObject({ domain, years: z.int().min(1).max(10).default(1) })
export const orderSchema = checkSchema.extend({
  nameservers: z.array(host).min(2).max(13).refine(ns => new Set(ns).size === ns.length),
  ownerHandle: handle,
  adminHandle: handle.optional(),
  techHandle: handle.optional(),
  billingHandle: handle.optional(),
  confirmPurchase: z.boolean().default(false),
  expectedPrice: priceSchema.optional()
})
