import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  CreateBucketCommand,
  ListObjectsV2Command,
  HeadObjectCommand,
  PutObjectCommand,
  CopyObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
} from '@aws-sdk/client-s3';
import app, { setR2ClientForTesting } from './index.js';

const AGENT_KEY = 'test-agent-key-0123456789abcdef';

function makeMockClient() {
  const store = new Map<string, { size: number; updatedAt: Date }>([
    ['TESTE-MUSE/existente.txt', { size: 10, updatedAt: new Date('2026-01-01T00:00:00Z') }],
    ['TESTE-MUSE/pasta/arquivo.png', { size: 20, updatedAt: new Date('2026-01-02T00:00:00Z') }],
  ]);
  const client = {
    store,
    async send(command: any) {
      if (command instanceof CreateBucketCommand) return {};
      if (command instanceof ListObjectsV2Command) {
        const prefix = command.input.Prefix || '';
        const delimiter = command.input.Delimiter;
        const keys = Array.from(store.keys()).filter((k) => k.startsWith(prefix));
        if (delimiter) {
          const prefixes = new Set<string>();
          const contents: any[] = [];
          for (const key of keys) {
            const rest = key.substring(prefix.length);
            const slash = rest.indexOf('/');
            if (slash >= 0) prefixes.add(prefix + rest.substring(0, slash + 1));
            else contents.push({ Key: key, Size: store.get(key)!.size, LastModified: store.get(key)!.updatedAt });
          }
          return {
            Contents: contents,
            CommonPrefixes: Array.from(prefixes).map((Prefix) => ({ Prefix })),
            IsTruncated: false,
          };
        }
        return {
          Contents: keys.map((Key) => ({ Key, Size: store.get(Key)!.size, LastModified: store.get(Key)!.updatedAt })),
          IsTruncated: false,
        };
      }
      if (command instanceof HeadObjectCommand) {
        const found = store.get(String(command.input.Key));
        if (!found) {
          const err: any = new Error('NotFound');
          err.name = 'NotFound';
          err.$metadata = { httpStatusCode: 404 };
          throw err;
        }
        return { ContentLength: found.size, LastModified: found.updatedAt };
      }
      if (command instanceof PutObjectCommand) {
        const body = command.input.Body;
        store.set(String(command.input.Key), {
          size: typeof body === 'string' ? body.length : ((body as any)?.length ?? 0),
          updatedAt: new Date(),
        });
        return {};
      }
      if (command instanceof CopyObjectCommand) {
        const sourceKey = decodeURIComponent(String(command.input.CopySource)).split('/').slice(1).join('/');
        const found = store.get(sourceKey);
        if (!found) throw new Error('NoSuchKey');
        store.set(String(command.input.Key), { ...found });
        return {};
      }
      if (command instanceof DeleteObjectCommand) {
        store.delete(String(command.input.Key));
        return {};
      }
      if (command instanceof DeleteObjectsCommand) {
        for (const obj of command.input.Delete?.Objects || []) store.delete(String(obj.Key));
        return {};
      }
      throw new Error(`Unexpected command: ${command?.constructor?.name}`);
    },
  };
  return client;
}

async function withServer(fn: (base: string, store: Map<string, any>) => Promise<void>) {
  process.env.AGENT_API_KEY = AGENT_KEY;
  process.env.R2_BUCKET_NAME = 'bkappi-test';
  const mock = makeMockClient();
  setR2ClientForTesting(mock as any);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  try {
    await fn(`http://127.0.0.1:${port}`, mock.store);
  } finally {
    setR2ClientForTesting(null);
    delete process.env.AGENT_API_KEY;
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

const auth = { 'X-Agent-Key': AGENT_KEY, 'Content-Type': 'application/json' };

test('agent routes reject missing and wrong keys, and emit no CORS', async () => {
  await withServer(async (base) => {
    const noKey = await fetch(`${base}/api/agent/health`);
    assert.equal(noKey.status, 401);
    const wrong = await fetch(`${base}/api/agent/health`, { headers: { 'X-Agent-Key': 'wrong' } });
    assert.equal(wrong.status, 401);
    const ok = await fetch(`${base}/api/agent/health`, { headers: auth });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('access-control-allow-origin'), null);
  });
});

test('agent list, tree, search and metadata read existing structure', async () => {
  await withServer(async (base) => {
    const list = await (await fetch(`${base}/api/agent/list?prefix=TESTE-MUSE`, { headers: auth })).json();
    assert.equal(list.files.length, 1);
    assert.equal(list.folders.length, 1);
    const search = await (await fetch(`${base}/api/agent/search?q=arquivo`, { headers: auth })).json();
    assert.equal(search.results[0].path, 'TESTE-MUSE/pasta/arquivo.png');
    const meta = await (await fetch(`${base}/api/agent/metadata?path=${encodeURIComponent('TESTE-MUSE/existente.txt')}`, { headers: auth })).json();
    assert.equal(meta.type, 'file');
    assert.equal(meta.size, 10);
  });
});

test('create-file conflicts with 409 and only overwrites with explicit flag', async () => {
  await withServer(async (base, store) => {
    const conflict = await fetch(`${base}/api/agent/create-file`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ path: 'TESTE-MUSE/existente.txt', content: 'novo' }),
    });
    assert.equal(conflict.status, 409);
    assert.equal(store.get('TESTE-MUSE/existente.txt')!.size, 10);
    const created = await fetch(`${base}/api/agent/create-file`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ path: 'TESTE-MUSE/novo.txt', content: 'ola' }),
    });
    assert.equal(created.status, 201);
    const overwrite = await fetch(`${base}/api/agent/create-file`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ path: 'TESTE-MUSE/existente.txt', content: 'novo', overwrite: true }),
    });
    assert.equal(overwrite.status, 201);
  });
});

test('folder creation conflicts, rename conflicts, delete requires confirm', async () => {
  await withServer(async (base, store) => {
    const folderConflict = await fetch(`${base}/api/agent/folder`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ path: 'TESTE-MUSE/pasta' }),
    });
    assert.equal(folderConflict.status, 409);
    const renameConflict = await fetch(`${base}/api/agent/rename`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ oldPath: 'TESTE-MUSE/existente.txt', newName: 'pasta' }),
    });
    assert.equal(renameConflict.status, 409);
    const renamed = await fetch(`${base}/api/agent/rename`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ oldPath: 'TESTE-MUSE/existente.txt', newName: 'renomeado.txt' }),
    });
    assert.equal(renamed.status, 200);
    assert.equal(store.has('TESTE-MUSE/renomeado.txt'), true);
    const deleteNoConfirm = await fetch(`${base}/api/agent/delete`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ paths: ['TESTE-MUSE/renomeado.txt'] }),
    });
    assert.equal(deleteNoConfirm.status, 400);
    assert.equal(store.has('TESTE-MUSE/renomeado.txt'), true);
    const deleted = await fetch(`${base}/api/agent/delete`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ paths: ['TESTE-MUSE/renomeado.txt'], confirm: true }),
    });
    assert.equal(deleted.status, 200);
    assert.equal(store.has('TESTE-MUSE/renomeado.txt'), false);
  });
});
