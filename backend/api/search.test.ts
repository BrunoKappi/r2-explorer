import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  ListObjectsV2Command,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import app, { setR2ClientForTesting } from './index.js';

function getAuthHeaders(): Record<string, string> {
  const pwd = (process.env.ACCESS_PASSWORD || '').trim().replace(/^["']|["']$/g, '');
  return pwd ? { 'X-Access-Password': pwd } : {};
}

test('recursive bucket search paginates all objects, returns full paths, and matches accented queries', async () => {
  const page1 = [
    { Key: '2025/arquivo.txt', Size: 100, LastModified: new Date('2026-01-01T00:00:00.000Z') },
  ];
  const page2 = [
    { Key: '2026/financeiro/relatÃ³rio-anual.pdf', Size: 2097152, LastModified: new Date('2026-02-01T00:00:00.000Z') },
    { Key: '2026/financeiro/resumo.txt', Size: 50, LastModified: new Date('2026-02-02T00:00:00.000Z') },
  ];

  const mockClient = {
    async send(command: any) {
      if (command instanceof CreateBucketCommand) return {};
      if (command instanceof ListObjectsV2Command) {
        if (!command.input.ContinuationToken) {
          return { Contents: page1, IsTruncated: true, NextContinuationToken: 'page-2' };
        }
        return { Contents: page2, IsTruncated: false };
      }
      throw new Error(`Unexpected command: ${command?.constructor?.name}`);
    },
  };

  setR2ClientForTesting(mockClient as any);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;

  try {
    const res = await fetch(
      `http://127.0.0.1:${port}/api/r2/objects?bucket=bkappi&search=${encodeURIComponent('relatório')}`,
      { headers: getAuthHeaders() }
    );
    assert.equal(res.status, 200);
    const items: any[] = await res.json();
    assert.equal(items.length, 1);
    assert.equal(items[0].path, '2026/financeiro/relatÃ³rio-anual.pdf');
    assert.equal(items[0].parentPath, '2026/financeiro');
    assert.equal(items[0].size, 2097152);
  } finally {
    setR2ClientForTesting(null);
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
