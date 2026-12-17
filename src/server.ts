import { buildApp } from './app.ts'
import { configFrom } from './config.ts'

const config = configFrom(process.env)
const app = buildApp(config)
const url = await app.listen({ host: config.host, port: config.port })
console.log('nic-cl-api', config.mode, url)
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => { void app.close() })
}
