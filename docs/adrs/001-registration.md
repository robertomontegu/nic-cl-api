# ADR 001 — Register through Openprovider and persist the operation locally

Accepted 2026-12-16. Supersedes none. Superseded by none.

## Context
An operator needs to register .cl names without a separate accreditation process.
[NIC Chile](https://registry.nic.cl/es/acreditacion/) limits registry access to
accredited agents. Browser checkout involves a customer session and payment.

## Decision
Use [Openprovider REST](https://developer.openprovider.com/) as the registration
channel. Keep a network-free simulator for contributors. A single self-hosted
service uses a persistent SQLite database, an authenticated HTTP interface and
separate namespaces per environment and reseller account. A key binds a normalized
order to a durable record. One unresolved order per domain can reach the provider.

## Consequences
A timeout can mean that money already moved. Reconcile using read-only queries
and retain the lock when the outcome is unknown. There is no distributed
transaction, automatic rollback or atomic provider price guarantee. Operators
must preserve the volume. Multiple independent replicas with separate databases
are unsupported. A shared transactional database would be needed to support them.

Affected specification: [registration](../specs/domains/registration.md).
