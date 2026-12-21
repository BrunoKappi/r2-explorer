import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  CreateBucketCommand,
} from '@aws-sdk/client-s3';
import app, { setR2ClientForTesting } from './index.js';

interface StoredObject {
  body: Buffer;
  contentType: string;
  lastModified: Date;
}

function createInMemoryS3Client(initialObjects: Record<string, { content: string; lastModified?: Date }> = {}) {
  const store = new Map<string, StoredObject>();
  for (const [key, value] of Object.entries(initialObjects)) {
    store.set(key, {
      body: Buffer.from(value.content, 'utf8'),
      contentType: 'text/plain',
      lastModified: value.lastModified ?? new Date('2026-01-15T10:00:00.000Z'),
    });
  }

  const client = {
    async send(command: any) {
      if (command instanceof CreateBucketCommand) {
        return {};
      }
      if (command instanceof HeadObjectCommand) {
        const key = command.input.Key as string;
        const obj = store.get(key);
        if (!obj) {
          const err: any = new Error('NotFound');
          err.name = 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return {
          ContentLength: obj.body.length,
          LastModified: obj.lastModified,
          ContentType: obj.contentType,
        };
      }
      if (command instanceof ListObjectsV2Command) {
        const prefix = (command.input.Prefix as string) || '';
        const contents = Array.from(store.entries())
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => ({
            Key: k,
            Size: v.body.length,
            LastModified: v.lastModified,
          }));
        return {
          Contents: contents,
          CommonPrefixes: [],
        };
      }
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key as string;
        const rawBody = command.input.Body;
        const body = Buffer.isBuffer(rawBody)
          ? rawBody
          : Buffer.from(String(rawBody || ''), 'utf8');
        store.set(key, {
          body,
          contentType: (command.input.ContentType as string) || 'application/octet-stream',
          lastModified: new Date(),
        });
        return {};
      }
      if (command instanceof CopyObjectCommand) {
        const copySource = decodeURIComponent(command.input.CopySource as string);
        const slashIdx = copySource.indexOf('/');
        const sourceKey = slashIdx >= 0 ? copySource.slice(slashIdx + 1) : copySource;
        const destKey = command.input.Key as string;
        const sourceObj = store.get(sourceKey);
        if (!sourceObj) {
          const err: any = new Error('NoSuchKey');
          err.name = 'NoSuchKey';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        store.set(destKey, {
          body: Buffer.from(sourceObj.body),
          contentType: sourceObj.contentType,
          lastModified: new Date(),
        });
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        const key = command.input.Key as string;
        store.delete(key);
        return {};
      }
      throw new Error(`Unsupported mock S3 command: ${command?.constructor?.name}`);
    },
  };

  return { client: client as any, store };
}

async function withTestServer(
  initialObjects: Record<string, { content: string; lastModified?: Date }>,
  fn: (baseUrl: string, store: Map<string, StoredObject>) => Promise<void>
) {
  const { client, store } = createInMemoryS3Client(initialObjects);
  setR2ClientForTesting(client);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await fn(baseUrl, store);
  } finally {
    setR2ClientForTesting(null);
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const pwd = (process.env.ACCESS_PASSWORD || '').trim().replace(/^["']|["']$/g, '');
  return {
    ...(pwd ? { 'X-Access-Password': pwd } : {}),
    ...extra,
  };
}

function buildUploadForm(
  bucketName: string,
  parentPath: string,
  fileName: string,
  content: string,
  conflictResolution?: 'overwrite' | 'keep_both'
) {
  const form = new FormData();
  form.append('bucketName', bucketName);
  form.append('parentPath', parentPath);
  if (conflictResolution) {
    form.append('conflictResolution', conflictResolution);
  }
  form.append('file', new Blob([content], { type: 'text/plain' }), fileName);
  return form;
}

test('normal upload succeeds when destination does not exist', async () => {
  await withTestServer({}, async (baseUrl, store) => {
    const res = await fetch(`${baseUrl}/api/r2/upload`, {
      method: 'POST',
      headers: getAuthHeaders(),
      body: buildUploadForm('bkappi', 'docs', 'novo.txt', 'hello world'),
    });

    assert.equal(res.status, 200);
    const data: any = await res.json();
    assert.equal(data.success, true);
    assert.equal(data.file.path, 'docs/novo.txt');
    assert.equal(store.get('docs/novo.txt')?.body.toString('utf8'), 'hello world');
  });
});

test('duplicate upload without confirmation returns 409 and never overwrites', async () => {
  const existingDate = new Date('2026-02-10T12:30:00.000Z');
  await withTestServer(
    { 'docs/relatorio.txt': { content: 'ORIGINAL', lastModified: existingDate } },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/upload`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: buildUploadForm('bkappi', 'docs', 'relatorio.txt', 'NEW_DATA'),
      });

      assert.equal(res.status, 409);
      const data: any = await res.json();
      assert.equal(data.code, 'FILE_EXISTS');
      assert.equal(data.existing.name, 'relatorio.txt');
      assert.equal(data.existing.size, 8);
      assert.equal(data.existing.updatedAt, existingDate.toISOString());
      assert.equal(store.get('docs/relatorio.txt')?.body.toString('utf8'), 'ORIGINAL');
    }
  );
});

test('duplicate upload with overwrite replaces existing file', async () => {
  await withTestServer(
    { 'docs/relatorio.txt': { content: 'ORIGINAL' } },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/upload`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: buildUploadForm('bkappi', 'docs', 'relatorio.txt', 'UPDATED', 'overwrite'),
      });

      assert.equal(res.status, 200);
      assert.equal(store.get('docs/relatorio.txt')?.body.toString('utf8'), 'UPDATED');
    }
  );
});

test('duplicate upload with keep_both saves with numeric suffix and preserves original', async () => {
  await withTestServer(
    {
      'docs/foto.png': { content: 'OLD_1' },
      'docs/foto (1).png': { content: 'OLD_2' },
    },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/upload`, {
        method: 'POST',
        headers: getAuthHeaders(),
        body: buildUploadForm('bkappi', 'docs', 'foto.png', 'NEW_IMG', 'keep_both'),
      });

      assert.equal(res.status, 200);
      const data: any = await res.json();
      assert.equal(data.file.path, 'docs/foto (2).png');
      assert.equal(data.file.name, 'foto (2).png');
      assert.equal(store.get('docs/foto.png')?.body.toString('utf8'), 'OLD_1');
      assert.equal(store.get('docs/foto (1).png')?.body.toString('utf8'), 'OLD_2');
      assert.equal(store.get('docs/foto (2).png')?.body.toString('utf8'), 'NEW_IMG');
    }
  );
});

test('normal rename succeeds when destination name does not exist', async () => {
  await withTestServer(
    { 'docs/antigo.txt': { content: 'CONTENT' } },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/rename`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          oldPath: 'docs/antigo.txt',
          newName: 'renomeado.txt',
        }),
      });

      assert.equal(res.status, 200);
      const data: any = await res.json();
      assert.equal(data.newPath, 'docs/renomeado.txt');
      assert.equal(store.has('docs/antigo.txt'), false);
      assert.equal(store.get('docs/renomeado.txt')?.body.toString('utf8'), 'CONTENT');
    }
  );
});

test('duplicate rename without confirmation returns 409 and preserves both files', async () => {
  const targetDate = new Date('2026-03-01T08:00:00.000Z');
  await withTestServer(
    {
      'docs/origem.txt': { content: 'SOURCE_CONTENT' },
      'docs/destino.txt': { content: 'EXISTING_TARGET', lastModified: targetDate },
    },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/rename`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          oldPath: 'docs/origem.txt',
          newName: 'destino.txt',
        }),
      });

      assert.equal(res.status, 409);
      const data: any = await res.json();
      assert.equal(data.code, 'FILE_EXISTS');
      assert.equal(data.existing.name, 'destino.txt');
      assert.equal(data.existing.size, 15);
      assert.equal(data.existing.updatedAt, targetDate.toISOString());
      assert.equal(store.get('docs/origem.txt')?.body.toString('utf8'), 'SOURCE_CONTENT');
      assert.equal(store.get('docs/destino.txt')?.body.toString('utf8'), 'EXISTING_TARGET');
    }
  );
});

test('duplicate rename with overwrite replaces destination and deletes source', async () => {
  await withTestServer(
    {
      'docs/origem.txt': { content: 'SOURCE_CONTENT' },
      'docs/destino.txt': { content: 'EXISTING_TARGET' },
    },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/rename`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          oldPath: 'docs/origem.txt',
          newName: 'destino.txt',
          conflictResolution: 'overwrite',
        }),
      });

      assert.equal(res.status, 200);
      assert.equal(store.has('docs/origem.txt'), false);
      assert.equal(store.get('docs/destino.txt')?.body.toString('utf8'), 'SOURCE_CONTENT');
    }
  );
});

test('duplicate rename with keep_both renames with suffix and preserves existing', async () => {
  await withTestServer(
    {
      'docs/origem.txt': { content: 'SOURCE_CONTENT' },
      'docs/destino.txt': { content: 'EXISTING_TARGET' },
    },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/rename`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          oldPath: 'docs/origem.txt',
          newName: 'destino.txt',
          conflictResolution: 'keep_both',
        }),
      });

      assert.equal(res.status, 200);
      const data: any = await res.json();
      assert.equal(data.newPath, 'docs/destino (1).txt');
      assert.equal(store.has('docs/origem.txt'), false);
      assert.equal(store.get('docs/destino.txt')?.body.toString('utf8'), 'EXISTING_TARGET');
      assert.equal(store.get('docs/destino (1).txt')?.body.toString('utf8'), 'SOURCE_CONTENT');
    }
  );
});
