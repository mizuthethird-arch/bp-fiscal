# bp-fiscal

Fiscal service of Bar Praza. Express 5 on `@barpraza/service-kit`, MySQL 8.4, RabbitMQ. Node 22, ESM, pnpm.

## What it does

- Issues simplified and full invoices for collected and fully paid orders (`POST /api/v1/orders/{id}/invoice`).
- Numbers each series (`S` simplified, `F` full, `R` corrective) without gaps and splits the VAT of each rate, 10% and 21%.
- Writes one Veri\*factu record per invoice, chained to the previous one with a SHA-256 hash, and queues `fiscal.record_created`.
- Sends pending records to the AEAT through a SOAP client (the wiremock mock in development), in the order of the chain, and keeps the answer.
- Checks the whole chain (`GET /internal/chain/verify`, service token with `fiscal.verify`).
- Issues corrective invoices (`POST /api/v1/invoices/{id}/rectify`) with negative amounts.
- Lists the invoice book (`GET /api/v1/invoices`) and shows one record (`GET /api/v1/invoices/{id}/record`).
- Generates the Z report of a closed shift or business day (`POST /api/v1/z-reports`): invoices, VAT, payments by method and refunds of the period. The same period answers the same report. `first_number` and `last_number` are the ticket series (`S`) numbers.
- Exports a period (`POST /api/v1/accounting/exports`, target `csv`, `holded`, `a3` or `quickbooks`, at most a year) as a file with a 24 hour link. The same target and period is sent once; a failed one is sent again on the next ask.
- Consumes `order.collected`, `payment.succeeded`, `payment.refunded`, `shift.closed` and `business_day.closed` from the queue `fiscal.events`.

The HTTP contract is `fiscal.yaml` in `@barpraza/contracts`. More detail: [Veri\*factu](docs/verifactu.md) and [accounting exports](docs/exports.md).

## Layout

| Folder               | Holds                                                            |
| -------------------- | ---------------------------------------------------------------- |
| `src/domain`         | VAT split, record hash, dates, export files. No framework code.  |
| `src/application`    | Invoice service, AEAT submitter and its worker.                  |
| `src/infrastructure` | MySQL repositories.                                              |
| `src/adapters`       | The AEAT SOAP client, the accounting exporters and the S3 store. |
| `src/ports`          | The interfaces of those adapters.                                |
| `src/http`           | Routes and guards.                                               |
| `src/consumers`      | The RabbitMQ consumer.                                           |
| `migrations`         | SQL migrations, with their `down` files.                         |

## Run the checks

```
pnpm install
pnpm typecheck && pnpm lint && pnpm format:check
pnpm coverage
```

Tests start MySQL and RabbitMQ with Testcontainers, so Docker must be running. Coverage must stay at 98% or more.
