# Openprovider registration

The adapter calls [Openprovider REST v1](https://developer.openprovider.com/es/get-started.html)
for one configured reseller account. The HTTP service owns caller authentication,
input validation, purchase approval, price limits and durable request identity.

### Requirement OP-REQ-001 — Authenticate once per session

Use the configured environment's HTTPS origin, reject redirects, bound each request
and keep credentials, tokens, contact details and raw responses out of results and
errors. Share a login across concurrent requests and expire the token before 48 hours.

#### OP-AC-001 — Isolated sessions

Given concurrent sandbox requests and a separate production client, each client
uses its own endpoint and bearer token. An authentication failure invalidates
the token for the next request. It never causes an automatic purchase retry.

### Requirement OP-REQ-002 — Quote the selected term

#### OP-AC-002 — Verified quote

Given one normalized .cl domain, accept exactly one matching
[availability result](https://openprovider.help/books/api-integrations/page/2-domains-api-check-domain).
Only a free, non-premium domain can yield a reseller quote. Request the
[actual term price](https://openprovider.help/books/api-integrations/page/3-domains-api-how-to-retrieve-domain-price)
for multiple years or a missing annual quote. Never infer it by multiplication.
Unknown statuses and malformed prices must not authorize an order.

### Requirement OP-REQ-003 — Submit once and reconcile conservatively

#### OP-AC-003 — Single submission

Given an approved order, send a single [create request](https://openprovider.help/books/api-integrations/page/13-domains-api-how-to-create-a-domain)
with existing contact handles, nameservers, renewal disabled and the local ID in
the comments. Exclude premium acceptance. Return only the provider ID, status,
expiry if present and relevant [error code](https://openprovider.help/books/api-integrations/page/api-error-codes).
A timeout, malformed result, server
failure or unrecognized error leaves the outcome uncertain.

#### OP-AC-004 — Confirm a matching record

Given a pending or uncertain submission, read the exact domain by known provider ID
or find a unique match by domain and exact local ID comment. Ignore unrelated,
deleted or unverifiable records. Interpret [ACT, REQ and FAI](https://openprovider.help/books/domains/page/what-is-the-status-of-my-domain-request)
as registered, pending and rejected, respectively. Reconciliation never submits
another order.

## Traceability

All cases use a local HTTP transport substitute in [test/openprovider.test.ts](../../../test/openprovider.test.ts).

| Scenario | Test case |
| --- | --- |
| OP-AC-001 | `[OP-AC-001] isolates logins, shares tokens and expires them` |
| OP-AC-001 | `[OP-AC-001] clears invalid sessions without leaking credentials` |
| OP-AC-002 | `[OP-AC-002] verifies the requested domain and reseller price` |
| OP-AC-002 | `[OP-AC-002] quotes the requested term and declines premiums` |
| OP-AC-003 | `[OP-AC-003] sends a single order with no renewal or premium consent` |
| OP-AC-003 | `[OP-AC-003] separates explicit rejections from uncertain outcomes` |
| OP-AC-004 | `[OP-AC-004] reconciles by provider ID and exact domain` |
| OP-AC-004 | `[OP-AC-004] requires one matching order comment without a provider ID` |

## Verification limits

Real account permissions, sandbox coverage for .cl and successful paid registration
remain unverified. IDNs use the [Spanish script](https://openprovider.help/books/domains/page/idn-domains)
with ACE names. Verify extension support with the reseller before live use.
The provider has no atomic standard-price cap in its [create schema](https://developer.openprovider.com/data/swagger.json).

See [ADR 001](../../adrs/001-registration.md) and the [HTTP contract](registration.md).
