import { z } from 'zod'

const environment = z.object({
  API_KEY: z.string().regex(/^[A-Za-z0-9._~-]{32,256}$/),
  MODE: z.enum(['mock', 'sandbox', 'production']).default('mock'),
  ENABLE_PURCHASES: z.enum(['true', 'false']).default('false'),
  OPENPROVIDER_USERNAME: z.string().trim().default(''),
  OPENPROVIDER_PASSWORD: z.string().default(''),
  DATABASE_PATH: z.string().trim().min(1).default('data/domains.sqlite'),
  HOST: z.string().min(1).default('127.0.0.1'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
})

export function configFrom(env: NodeJS.ProcessEnv) {
  const result = environment.safeParse(env)
  if (!result.success) {
    throw Error('Invalid configuration: ' + result.error.issues.map(i => i.path[0]).join(', '))
  }
  const e = result.data
  if (e.MODE !== 'mock') {
    if (!e.OPENPROVIDER_USERNAME || !e.OPENPROVIDER_PASSWORD.trim()) {
      throw Error('Set OPENPROVIDER_USERNAME and OPENPROVIDER_PASSWORD')
    }
    if (e.MODE === 'production' && (e.DATABASE_PATH === ':memory:' || e.DATABASE_PATH.startsWith('file:'))) {
      throw Error('Production requires a persistent DATABASE_PATH')
    }
  }
  return {
    apiKey: e.API_KEY,
    mode: e.MODE,
    enablePurchases: e.ENABLE_PURCHASES === 'true',
    username: e.MODE === 'mock' ? '' : e.OPENPROVIDER_USERNAME,
    password: e.MODE === 'mock' ? '' : e.OPENPROVIDER_PASSWORD,
    database: e.DATABASE_PATH,
    host: e.HOST,
    port: e.PORT
  }
}

export type Config = ReturnType<typeof configFrom>
