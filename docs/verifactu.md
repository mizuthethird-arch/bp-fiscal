# Veri\*factu in bp-fiscal

## Who issues tickets

The decision in `bp-platform/docs/decisions/verifactu.md` (approved 2026-11-22) is that v1 issues no fiscal tickets. The gestoría has not confirmed it yet. This service is built and runs against a mock, so nothing here reaches the AEAT. Turning it on for real is a Part 2 task and needs that confirmation first.

## The record

Every invoice writes one row in `verifactu_records` in the same transaction. A corrective invoice (series `R`) writes one too. The hash is SHA-256 in upper case over these fields, joined with `&` in this order:

| Field                      | Value                                        |
| -------------------------- | -------------------------------------------- |
| `IDEmisorFactura`          | NIF of the bar (`ISSUER_NIF`)                |
| `NumSerieFactura`          | Series and number, `S-12`                    |
| `FechaExpedicionFactura`   | Calendar date in Madrid, `dd-mm-yyyy`        |
| `TipoFactura`              | `F1` full, `F2` simplified, `R1` corrective  |
| `CuotaTotal`               | Total VAT, two decimals                      |
| `ImporteTotal`             | Total, two decimals                          |
| `Huella`                   | Hash of the previous record, empty the first |
| `FechaHoraHusoGenRegistro` | Moment of the record                         |

`GET /internal/chain/verify` recomputes every hash. It answers `valid`, `record_count` and `broken_at`: the first invoice that does not match, or `chain` when the last records are missing. It needs a service token with `fiscal.verify`.

`invoices` and `verifactu_records` are append-only. In the platform, the job `fiscal-grants` takes `UPDATE` and `DELETE` on both tables away from the database user of the service. What the AEAT answers lives in `verifactu_submissions`.

## The QR

`AEAT_QR_URL?nif=<NIF>&numserie=<series-number>&fecha=<dd-mm-yyyy>&importe=<total>`

## Sending

The submitter sends pending records in the order of the chain. When the AEAT does not answer, the record stays pending, nothing after it is sent and the next round starts with it. There is no limit of attempts. `Correcto` and `AceptadoConErrores` count as accepted. `Incorrecto` is rejected and keeps the reason.

## Contract test

`test/contract/aeat.contract.test.ts` covers accepted, accepted with errors, rejected and no answer. By default it uses the mock answers. Against the AEAT test environment:

```
CONTRACT_TARGET=sandbox AEAT_SANDBOX_URL=<url> AEAT_SANDBOX_NIF=<nif> pnpm vitest run test/contract
```

That run has never been done: it needs the certificate below.

## Missing for Part 2

- A client certificate, and TLS with it in the SOAP client.
- `SistemaInformatico`, `IDVersion`, `NombreRazonEmisor` and `DescripcionOperacion` in the envelope.
- `Destinatarios` on full invoices and the rectified invoice on corrective ones.
- The previous invoice (NIF, number and date) in `RegistroAnterior`, not only its hash.
- The moment of the record with its time zone offset, in place of `Z`.
- Validation against the published XSD, and the waiting time the AEAT asks for between two sendings.
