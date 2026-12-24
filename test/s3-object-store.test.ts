import { GenericContainer, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createS3ObjectStore } from '../src/adapters/s3-object-store.js';

let seaweed: StartedTestContainer;
let endpoint: string;

beforeAll(async () => {
  seaweed = await new GenericContainer('chrislusf/seaweedfs:4.00')
    .withCommand(['server', '-s3', '-dir=/data'])
    .withExposedPorts(8333)
    .start();
  endpoint = `http://${seaweed.getHost()}:${String(seaweed.getMappedPort(8333))}`;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const created = await fetch(`${endpoint}/bp-exports`, { method: 'PUT' }).catch(() => undefined);
    if (created?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error('seaweedfs did not start');
}, 300_000);
afterAll(async () => {
  await seaweed.stop();
});

const store = () =>
  createS3ObjectStore({
    endpoint,
    publicEndpoint: endpoint,
    bucket: 'bp-exports',
    accessKey: 'bp-fiscal',
    secretKey: 'bp-fiscal-test',
  });

describe('createS3ObjectStore', () => {
  it('stores a CSV and gives a URL that downloads it and lasts the seconds asked', async () => {
    await store().put('bar/orders/1.csv', Buffer.from('id\r\n1\r\n'), 'text/csv', 'facturas.csv');
    const url = await store().signedGetUrl('bar/orders/1.csv', 900);
    expect(new URL(url).searchParams.get('X-Amz-Expires')).toBe('900');
    const res = await fetch(url);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toBe('attachment; filename="facturas.csv"');
    expect(await res.text()).toBe('id\r\n1\r\n');
  });

  it('signs the URL with the public endpoint', async () => {
    const other = createS3ObjectStore({
      endpoint,
      publicEndpoint: 'http://127.0.0.1:8333',
      bucket: 'bp-exports',
      accessKey: 'bp-fiscal',
      secretKey: 'bp-fiscal-test',
    });
    expect(await other.signedGetUrl('a.csv', 60)).toMatch(/^http:\/\/127\.0\.0\.1:8333\/bp-exports\/a\.csv\?/);
  });

  it('removes an object, leaves the others and accepts one that is already gone', async () => {
    await store().put('bar/old.csv', Buffer.from('old'), 'text/csv', 'old.csv');
    await store().put('bar/new.csv', Buffer.from('new'), 'text/csv', 'new.csv');
    await store().remove('bar/old.csv');
    expect((await fetch(await store().signedGetUrl('bar/old.csv', 60))).status).toBe(404);
    expect((await fetch(await store().signedGetUrl('bar/new.csv', 60))).status).toBe(200);
    await expect(store().remove('bar/old.csv')).resolves.toBeUndefined();
  });
});
