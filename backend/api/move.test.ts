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

function getAuthHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const pwd = (process.env.ACCESS_PASSWORD || '').trim().replace(/^["']|["']$/g, '');
  return {
    ...(pwd ? { 'X-Access-Password': pwd } : {}),
    ...extra,
  };
}

function createInMemoryS3Client(initialObjects: Record<string, string> = {}) {
  const store = new Map<string, { body: Buffer; lastModified: Date }>();
  for (const [key, content] of Object.entries(initialObjects)) {
    store.set(key, {
      body: Buffer.from(content, 'utf8'),
      lastModified: new Date('2026-04-10T10:00:00.000Z'),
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
        return { ContentLength: obj.body.length, LastModified: obj.lastModified };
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
        return { Contents: contents, CommonPrefixes: [], IsTruncated: false };
      }
      if (command instanceof PutObjectCommand) {
        const key = command.input.Key as string;
        const rawBody = command.input.Body;
        store.set(key, {
          body: Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8'),
          lastModified: new Date(),
        });
        return {};
      }
      if (command instanceof CopyObjectCommand) {
        const copySource = decodeURIComponent(command.input.CopySource as string);
        const sourceKey = copySource.slice(copySource.indexOf('/') + 1);
        const destKey = command.input.Key as string;
        const src = store.get(sourceKey);
        if (!src) {
          const err: any = new Error('NoSuchKey');
          err.name = 'NoSuchKey';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        store.set(destKey, { body: Buffer.from(src.body), lastModified: new Date() });
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        store.delete(command.input.Key as string);
        return {};
      }
      throw new Error(`Unsupported command: ${command?.constructor?.name}`);
    },
  };

  return { client: client as any, store };
}

async function withTestServer(
  initialObjects: Record<string, string>,
  fn: (baseUrl: string, store: Map<string, { body: Buffer; lastModified: Date }>) => Promise<void>
) {
  const { client, store } = createInMemoryS3Client(initialObjects);
  setR2ClientForTesting(client);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`, store);
  } finally {
    setR2ClientForTesting(null);
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('recursive folder listing includes newly created and empty folders', async () => {
  await withTestServer(
    {
      'docs/arquivo.txt': 'ok',
      'docs/vazia/': '',
    },
    async (baseUrl) => {
      // Create a new empty folder at root
      const createRes = await fetch(`${baseUrl}/api/r2/folder`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          parentPath: '',
          folderName: 'recem-criada',
        }),
      });
      assert.equal(createRes.status, 200);

      const listRes = await fetch(`${baseUrl}/api/r2/objects?bucket=bkappi&recursive=true`, {
        headers: getAuthHeaders(),
      });
      assert.equal(listRes.status, 200);
      const folders: any[] = await listRes.json();
      const paths = folders.map((f) => f.path);

      assert.ok(paths.includes('docs'));
      assert.ok(paths.includes('docs/vazia'));
      assert.ok(paths.includes('recem-criada'));
    }
  );
});

test('move endpoint blocks moving a folder into itself or its subfolders', async () => {
  await withTestServer(
    {
      'docs/sub/item.txt': 'hello',
    },
    async (baseUrl, store) => {
      const selfMoveRes = await fetch(`${baseUrl}/api/r2/move`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          paths: ['docs'],
          targetPath: 'docs',
        }),
      });
      assert.equal(selfMoveRes.status, 400);

      const childMoveRes = await fetch(`${baseUrl}/api/r2/move`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          paths: ['docs'],
          targetPath: 'docs/sub',
        }),
      });
      assert.equal(childMoveRes.status, 400);
      assert.equal(store.has('docs/sub/item.txt'), true);
    }
  );
});

test('move endpoint moves file to another folder normally', async () => {
  await withTestServer(
    {
      'origem/nota.txt': 'conteudo',
      'destino/': '',
    },
    async (baseUrl, store) => {
      const res = await fetch(`${baseUrl}/api/r2/move`, {
        method: 'POST',
        headers: getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucketName: 'bkappi',
          paths: ['origem/nota.txt'],
          targetPath: 'destino',
        }),
      });
      assert.equal(res.status, 200);
      assert.equal(store.has('origem/nota.txt'), false);
      assert.equal(store.get('destino/nota.txt')?.body.toString('utf8'), 'conteudo');
    }
  );
});
