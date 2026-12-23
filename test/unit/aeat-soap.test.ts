import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { buildEnvelope, createSoapAeatClient, parseAnswer } from '../../src/adapters/aeat-soap.js';
import type { AeatRecord } from '../../src/ports/aeat.js';

const record: AeatRecord = {
  series: 'S',
  number: 7,
  date: '2026-12-20',
  type: 'F2',
  vatCents: 250,
  vatLines: [
    { vat_rate_bp: 1000, base_cents: 2000, vat_cents: 200 },
    { vat_rate_bp: 2100, base_cents: 500, vat_cents: 50 },
  ],
  totalCents: 2750,
  previousHash: 'AB'.repeat(32),
  hash: 'CD'.repeat(32),
  generatedAt: '2026-12-20T10:00:00.000Z',
};
const settings = { url: 'http://aeat.test/ws', issuerNif: '99999999R', issuerName: 'Bar <Praza> & Co' };
const mock = (name: string) => readFileSync(`test/fixtures/${name}`, 'utf8');
const okXml = `<r:Respuesta><r:EstadoRegistro>Correcto</r:EstadoRegistro></r:Respuesta>`;

describe('buildEnvelope', () => {
  it('carries the invoice id, the amounts, the chain and the hash, and escapes the issuer name', () => {
    const xml = buildEnvelope(settings, record);
    expect(xml).toContain('<sf:NumSerieFactura>S-7</sf:NumSerieFactura>');
    expect(xml).toContain('<sf:FechaExpedicionFactura>20-12-2026</sf:FechaExpedicionFactura>');
    expect(xml).toContain('<sf:TipoFactura>F2</sf:TipoFactura>');
    expect(xml).toContain(
      '<sf:TipoImpositivo>21.00</sf:TipoImpositivo><sf:BaseImponibleOimporteNoSujeto>5.00</sf:BaseImponibleOimporteNoSujeto><sf:CuotaRepercutida>0.50</sf:CuotaRepercutida>',
    );
    expect(xml.match(/<sf:DetalleDesglose>/g)).toHaveLength(2);
    expect(xml).toContain('<sf:CuotaTotal>2.50</sf:CuotaTotal>');
    expect(xml).toContain('<sf:ImporteTotal>27.50</sf:ImporteTotal>');
    expect(xml).toContain(`<sf:RegistroAnterior><sf:Huella>${'AB'.repeat(32)}</sf:Huella></sf:RegistroAnterior>`);
    expect(xml).toContain(`<sf:Huella>${'CD'.repeat(32)}</sf:Huella>`);
    expect(xml).toContain('Bar &lt;Praza&gt; &amp; Co');
  });

  it('marks the first record of the chain', () => {
    expect(buildEnvelope(settings, { ...record, previousHash: null })).toContain(
      '<sf:PrimerRegistro>S</sf:PrimerRegistro>',
    );
  });
});

describe('parseAnswer', () => {
  it('accepts the Correcto answer of the AEAT mock', () => {
    expect(parseAnswer(mock('regfactu-ok.xml'))).toEqual({ accepted: true, message: null });
  });

  it('accepts a record accepted with errors', () => {
    expect(parseAnswer(okXml.replace('Correcto', 'AceptadoConErrores'))).toEqual({ accepted: true, message: null });
  });

  it('rejects an Incorrecto answer with its error text', () => {
    const xml =
      '<r:EstadoRegistro>Incorrecto</r:EstadoRegistro><r:DescripcionErrorRegistro>NIF no censado</r:DescripcionErrorRegistro>';
    expect(parseAnswer(xml)).toEqual({ accepted: false, message: 'NIF no censado' });
  });

  it('throws on the SOAP fault of the AEAT mock and on a fault without text', () => {
    expect(() => parseAnswer(mock('regfactu-fault.xml'))).toThrow();
    expect(() => parseAnswer('<env:Fault></env:Fault>')).toThrow('SOAP fault');
  });

  it('throws on an answer with no record state', () => {
    expect(() => parseAnswer('<html>gateway</html>')).toThrow('no EstadoRegistro');
  });
});

describe('createSoapAeatClient', () => {
  it('posts the envelope as text/xml and reads the answer', async () => {
    const fetcher = vi.fn(() => Promise.resolve(new Response(okXml)));
    const answer = await createSoapAeatClient({ ...settings, fetcher: fetcher as unknown as typeof fetch }).submit(
      record,
    );
    expect(answer).toEqual({ accepted: true, message: null });
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://aeat.test/ws');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toContain('text/xml');
    expect(String(init.body)).toContain('S-7');
  });

  it('rejects when the AEAT cannot be reached', async () => {
    const fetcher = vi.fn(() => Promise.reject(new Error('down')));
    await expect(
      createSoapAeatClient({ ...settings, fetcher: fetcher as unknown as typeof fetch }).submit(record),
    ).rejects.toThrow('down');
  });

  it('uses the global fetch by default', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(okXml));
    await createSoapAeatClient(settings).submit(record);
    expect(spy).toHaveBeenCalledOnce();
    spy.mockRestore();
  });
});
