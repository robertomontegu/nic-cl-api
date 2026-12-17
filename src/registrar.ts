export type Price = { amount: number, currency: string }

export type Order = {
  domain: string
  years: number
  nameservers: string[]
  ownerHandle: string
  adminHandle: string
  techHandle: string
  billingHandle: string
}

export type Quote = { available: boolean, premium: boolean, price: Price | null }

export type Outcome = {
  status: 'registered' | 'pending' | 'rejected'
  providerId?: number
  providerCode?: number
  expiresAt?: string
}

export interface Registrar {
  check(domain: string, years: number): Promise<Quote>
  create(order: Order, id: string): Promise<Outcome>
  lookup(domain: string, id: string, providerId?: number): Promise<Outcome | null>
}
