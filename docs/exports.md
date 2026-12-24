# Accounting exports

`POST /api/v1/accounting/exports` writes the invoices of a period, by business date. `PROVIDER_ACCOUNTING` chooses how:

| Value  | What it does                                                                                                   |
| ------ | -------------------------------------------------------------------------------------------------------------- |
| `file` | Writes a file to the bucket `bp-exports`. The answer has a `download_url` that works for 24 hours. The default |
| `api`  | Posts the period to `ACCOUNTING_URL/<target>`, a mock today. There is no file                                  |

Asking again for the same target and period answers the same export with a new link. The file is not written again, so export a period after it ends.

**DEMO, pendiente de confirmar.** The formats and the VAT rates below are the ones of Part 1. The gestoría has not confirmed them.

With `RETENTION=on`, a daily job deletes each file after `EXPORT_RETENTION_DAYS` (7) and its export. The same period then writes a new file.

## CSV (`csv`, `holded`, `quickbooks`)

UTF-8 with a byte order mark, semicolons and decimal commas, one row for each invoice:

`fecha;numero;tipo;rectifica_a;cliente;nif;base_10;iva_10;base_21;iva_21;total`

A corrective invoice has negative amounts. A customer name that starts like a formula gets an apostrophe.

## A3 (`a3`)

A `SUENLACE.DAT` style file: Latin-1, 254 characters in each line and CRLF. Each invoice has a header (type 1, or 2 when it is corrective) and one detail (type 9) for each VAT rate. Sales go to `700000000000` and the customer is `430000000000`. `A3_COMPANY_CODE` is the company.

The positions were written without the official A3 layout at hand. Import one test file in A3 before using it.

## VAT rates

The rate comes from the variant in the carta, travels in `order.collected` and stays on the invoice. An order without rates is all at 10%. A discount lowers each rate in proportion.
