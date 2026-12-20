# bp-fiscal

Fiscal service of Bar Praza. Express 5 on `@barpraza/service-kit`, MySQL 8.4, RabbitMQ. Node 22, ESM, pnpm.

## What it does

- Issues simplified and full invoices for collected and fully paid orders (`POST /api/v1/orders/{id}/invoice`).
- Numbers each series (`S` simplified, `F` full, `R` corrective) without gaps and splits the 10% VAT.
- Writes one Veri\*factu record per invoice, chained to the previous one with a SHA-256 hash, and queues `fiscal.record_created`.
- Sends pending records to the AEAT through a SOAP client (the wiremock mock in development) and keeps the answer.
- Issues corrective invoices (`POST /api/v1/invoices/{id}/rectify`) with negative amounts.
- Lists the invoice book (`GET /api/v1/invoices`) and shows one record (`GET /api/v1/invoices/{id}/record`).
- Consumes `order.collected`, `payment.succeeded`, `payment.refunded`, `shift.closed` and `business_day.closed` from the queue `fiscal.events`.

The HTTP contract is `fiscal.yaml` in `@barpraza/contracts`.

## Layout

| Folder               | Holds                                                    |
| -------------------- | -------------------------------------------------------- |
| `src/domain`         | VAT split, record hash, dates. No framework code.        |
| `src/application`    | Invoice service, AEAT submitter and its worker.          |
| `src/infrastructure` | MySQL repositories.                                      |
| `src/adapters`       | The AEAT SOAP client.                                    |
| `src/ports`          | The AEAT client interface.                               |
| `src/http`           | Routes and guards.                                       |
| `src/consumers`      | The RabbitMQ consumer.                                   |
| `migrations`         | SQL migrations, with their `down` files.                 |

## Run the checks

```
pnpm install
pnpm typecheck && pnpm lint && pnpm format:check
pnpm coverage
```

Tests start MySQL and RabbitMQ with Testcontainers, so Docker must be running. Coverage must stay at 98% or more.
