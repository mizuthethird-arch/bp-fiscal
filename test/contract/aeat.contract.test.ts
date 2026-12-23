import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSoapAeatClient } from '../../src/adapters/aeat-soap.js';
import { recordHash } from '../../src/domain/record-hash.js';
import type { AeatRecord } from '../../src/ports/aeat.js';

const sandbox = process.env['CONTRACT_TARGET'] === 'sandbox';
const issuerNif = process.env['AEAT_SANDBOX_NIF'] ?? '99999999R';
const generatedAt = new Date().toISOString();
const [year = '', month = '', day = ''] = generatedAt.slice(0, 10).split('-');

let server: Server | undefined;
let url = process.env['AEAT_SANDBOX_URL'] ?? '';

/** The answers of the bp-platform AEAT mock, chosen by the invoice number as the WireMock mappings do. */
function answerOf(body: string): { status: number; file: string } {
  if (body.includes('>S-9001<')) return { status: 200, file: 'regfactu-accepted-with-errors.xml' };
  if (body.includes('>S-9002<')) return { status: 200, file: 'regfactu-rejected.xml' };
  if (body.includes('>S-9003<')) return { status: 503, file: 'regfactu-unavailable.html' };
  return { status: 200, file: 'regfactu-ok.xml' };
}

beforeAll(async () => {
  if (sandbox) return;
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      const { status, file } = answerOf(body);
      res.writeHead(status, { 'Content-Type': 'text/xml; charset=utf-8' });
      res.end(readFileSync(`test/fixtures/${file}`));
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});
afterAll(() => server?.close());

function record(number: number, nif = issuerNif): AeatRecord {
  const invoice = {
    series: 'S',
    number,
    date: `${year}-${month}-${day}`,
    type: 'F2' as const,
    vatCents: 100,
    totalCents: 1100,
    previousHash: null,
    generatedAt,
  };
  return {
    ...invoice,
    vatLines: [{ vat_rate_bp: 1000, base_cents: 1000, vat_cents: 100 }],
    hash: recordHash({ ...invoice, issuerNif: nif }),
  };
}
const submit = (aeatRecord: AeatRecord) =>
  createSoapAeatClient({ url, issuerNif, issuerName: 'Bar Praza' }).submit(aeatRecord);

describe(`AEAT contract against ${sandbox ? 'the AEAT test environment' : 'the mock answers'}`, () => {
  it('accepts a correct record', async () => {
    expect(await submit(record(1))).toEqual({ accepted: true, message: null });
  });

  it('accepts a record with errors and keeps the warning', async () => {
    const answer = await submit({ ...record(9001), hash: sandbox ? 'A'.repeat(64) : record(9001).hash });
    expect(answer.accepted).toBe(true);
    expect(answer.message).not.toBeNull();
  });

  it('rejects a wrong record and keeps the reason', async () => {
    const answer = await submit({ ...record(9002), date: sandbox ? '2000-01-01' : record(9002).date });
    expect(answer.accepted).toBe(false);
    expect(answer.message).not.toBeNull();
  });

  it.skipIf(sandbox)('gives no answer when the AEAT is down, so the record stays pending', async () => {
    await expect(submit(record(9003))).rejects.toThrow();
  });
});
