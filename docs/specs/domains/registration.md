# Register .cl domains

A trusted backend operates one reseller account per installation. End customers
never receive its API key. These requirements apply to the HTTP API. Real .cl
registry behavior requires separate verification with an enabled account.

## CL-REQ-001 — Access and deployment
- CL-AC-001. Given no credentials, only health and the OpenAPI contract are public.
  Invalid requests must not reveal secrets or cause provider operations.
- CL-AC-002. Given missing secrets, an invalid mode or non-persistent live storage,
  startup fails. Default mode simulates everything without network access.

## CL-REQ-002 — Validate and quote
- CL-AC-003. The service accepts a single label under .cl, including Spanish IDNs.
  It validates the provider minimum and ACE maximum, years, distinct DNS hosts
  and contact references. It rejects unknown fields and unsafe coercions. A quote
  returns a reusable Unicode domain and a separate ASCII name.
- CL-AC-004. Given a valid name and term, the caller can check availability and
  reseller price without ordering. A simulated registration changes only local availability.

## CL-REQ-003 — Authorize and track a purchase
- CL-AC-005. A real purchase requires a server opt-in, caller confirmation and
  matching expected total and currency. An unavailable name, premium name, missing
  price, changed price or failed preflight never triggers creation.
- CL-AC-006. Given a valid registration request with an idempotency key, persist
  the attempt before submitting. Replays return the same operation across restarts.
  Changed input conflicts. Concurrent orders for the same name cannot charge twice.
- CL-AC-007. Given an uncertain or pending outcome, clients can reconcile it
  without a second create. An explicit rejection may be retried with a fresh key.
  Status is isolated by environment and account. Failures never expose provider payloads.
  Concurrent reads must never bury a successful creation behind a pending status.

## Traceability

Cases under `test/api.test.ts` use the exact titles below.

| Scenario | Test case |
| --- | --- |
| CL-AC-001 | [CL-AC-001] protect all domain operations |
| CL-AC-002 | [CL-AC-002] fail closed on unsafe configuration |
| CL-AC-003 | [CL-AC-003] canonicalize and validate the order |
| CL-AC-004 | [CL-AC-004] simulate quotes and orders without credentials |
| CL-AC-005 | [CL-AC-005] require a matching live quote and explicit consent |
| CL-AC-006 | [CL-AC-006] persist and serialize competing requests |
| CL-AC-007 | [CL-AC-007] reconcile uncertain outcomes without resubmitting |
| CL-AC-007 | [CL-AC-007] preserve success across overlapping status checks |

Also run `[CL-AC-002] start and stop an isolated HTTP server` in
`test/server.test.ts` and `[CL-AC-004] local HTTP simulation passed` in
`scripts/smoke.mjs` against a running mock container.

See [ADR 001](../../adrs/001-registration.md) and the [provider contract](openprovider.md).
