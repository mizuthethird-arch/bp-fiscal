import { createHash } from 'node:crypto';
import { aeatDate } from './dates.js';
import { euros } from './money.js';

export type InvoiceType = 'F1' | 'F2' | 'R1';

export interface HashInput {
  issuerNif: string;
  series: string;
  number: number;
  date: string;
  type: InvoiceType;
  vatCents: number;
  totalCents: number;
  previousHash: string | null;
  generatedAt: string;
}

/** The Veri*factu fingerprint: SHA-256 of the record fields in the order of the AEAT, 64 uppercase hex characters. */
export function recordHash(input: HashInput): string {
  const text = [
    `IDEmisorFactura=${input.issuerNif}`,
    `NumSerieFactura=${input.series}-${String(input.number)}`,
    `FechaExpedicionFactura=${aeatDate(input.date)}`,
    `TipoFactura=${input.type}`,
    `CuotaTotal=${euros(input.vatCents)}`,
    `ImporteTotal=${euros(input.totalCents)}`,
    `Huella=${input.previousHash ?? ''}`,
    `FechaHoraHusoGenRegistro=${input.generatedAt}`,
  ].join('&');
  return createHash('sha256').update(text, 'utf8').digest('hex').toUpperCase();
}

/** The AEAT address the QR of a ticket points to. */
export function qrUrl(
  base: string,
  issuerNif: string,
  series: string,
  number: number,
  date: string,
  totalCents: number,
) {
  const query = new URLSearchParams({
    nif: issuerNif,
    numserie: `${series}-${String(number)}`,
    fecha: aeatDate(date),
    importe: euros(totalCents),
  });
  return `${base}?${query.toString()}`;
}
