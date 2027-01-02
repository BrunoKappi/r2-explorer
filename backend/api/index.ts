/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import express from 'express';
import path from 'path';
import multer from 'multer';
import { Writable } from 'stream';
import cors from 'cors';
import { timingSafeEqual } from 'crypto';
import { ZipArchive } from 'archiver';
import {
  S3Client,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  CopyObjectCommand,
  GetObjectCommand,
  CreateBucketCommand
} from '@aws-sdk/client-s3';
import {
  findObjectConflict,
  resolveUniqueTargetKey,
  ExistingObjectInfo,
} from './conflictUtils.js';

// Load environment variables for local testing
import dotenv from 'dotenv';
dotenv.config({ override: true });

const app = express();
const PORT = process.env.PORT || 3080;

// Enable CORS
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map(o => o.trim()).filter(Boolean)
  : [
      'https://bkappi-bucket.netlify.app',
      'https://bucket.bkappi.com',
      'http://localhost:5173',
      'http://localhost:3000'
    ];

const corsMiddleware = cors({
  origin: allowedOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Access-Password']
});
// Agent routes are server-to-server only: no CORS headers are emitted for them.
app.use((req, res, next) => {
  if (req.path.startsWith('/api/agent')) return next();
  return corsMiddleware(req, res, next);
});

// Enable JSON bodies with limit up to 50MB
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Lazy initializer for S3/R2 client to avoid throwing on boot
let s3Client: S3Client | null = null;
let currentClientKey = '';
let testS3Client: S3Client | null = null;

export function setR2ClientForTesting(client: S3Client | null): void {
  testS3Client = client;
  verifiedBuckets.clear();
}

function sanitizeValue(val: string | undefined, fallback: string = ''): string {
  if (!val) return fallback;
  let s = val.trim();
  // Remove enclosing double quotes if any
  if (s.startsWith('"') && s.endsWith('"')) {
    s = s.substring(1, s.length - 1).trim();
  }
  // Remove enclosing single quotes if any
  if (s.startsWith("'") && s.endsWith("'")) {
    s = s.substring(1, s.length - 1).trim();
  }
  return s;
}

function resolveActualBucketName(bucketName: string | undefined): string {
  const sanitized = sanitizeValue(bucketName);
  const defaultBucketName = sanitizeValue(process.env.R2_BUCKET_NAME, '');
  const customDomain = sanitizeValue(process.env.R2_CUSTOM_DOMAIN, '');
  if (!sanitized || (customDomain && sanitized === customDomain)) {
    return defaultBucketName;
  }
  return sanitized;
}

const verifiedBuckets = new Set<string>();

async function ensureBucketExists(bucketName: string): Promise<void> {
  const cleanBucket = resolveActualBucketName(bucketName);
  if (!cleanBucket) return;
  if (verifiedBuckets.has(cleanBucket)) return;

  try {
    const client = getR2Client();
    console.log(`[R2] Verifying or auto-creating bucket: "${cleanBucket}"`);
    await client.send(new CreateBucketCommand({ Bucket: cleanBucket }));
    console.log(`[R2] Bucket "${cleanBucket}" is successfully ensured/created.`);
    verifiedBuckets.add(cleanBucket);
  } catch (err: any) {
    console.log(`[R2] Bucket "${cleanBucket}" initialized. Using existing bucket.`);
    verifiedBuckets.add(cleanBucket);
  }
}

function getR2Client(): S3Client {
  if (testS3Client) {
    return testS3Client;
  }
  const accessKeyId = sanitizeValue(process.env.R2_ACCESS_KEY_ID, '');
  const secretAccessKey = sanitizeValue(process.env.R2_SECRET_ACCESS_KEY, '');
  let endpoint = sanitizeValue(process.env.R2_ENDPOINT, '');

  console.log('[R2 Config] Loaded endpoint:', endpoint);

  try {
    if (endpoint) {
      if (endpoint.startsWith('http://') || endpoint.startsWith('https://')) {
        const parsed = new URL(endpoint);
        endpoint = parsed.origin;
      } else {
        const parsed = new URL('https://' + endpoint);
        endpoint = parsed.origin;
      }
    }
  } catch (e) {
    console.error('[R2 Config] Failed parsing endpoint as URL - using as is:', endpoint, e);
  }

  let s3Endpoint = endpoint;
  if (s3Endpoint && !s3Endpoint.includes('.r2.cloudflarestorage.com')) {
    const directEndpoint = sanitizeValue(process.env.R2_API_ENDPOINT || process.env.R2_ENDPOINT, '');
    if (directEndpoint) {
      try {
        if (directEndpoint.startsWith('http://') || directEndpoint.startsWith('https://')) {
          s3Endpoint = new URL(directEndpoint).origin;
        } else {
          s3Endpoint = new URL('https://' + directEndpoint).origin;
        }
      } catch (e) {
        s3Endpoint = directEndpoint;
      }
    }
    console.log('[R2 Config] Custom domain detected. Routing S3 client requests to endpoint:', s3Endpoint);
  }

  const clientKey = `${accessKeyId}:${secretAccessKey}:${s3Endpoint}`;

  if (!s3Client || currentClientKey !== clientKey) {
    console.log('[R2 Config] Initializing R2 Client with sanitized S3 endpoint:', s3Endpoint);
    
    s3Client = new S3Client({
      region: 'auto',
      endpoint: s3Endpoint,
      credentials: {
        accessKeyId,
        secretAccessKey,
      },
      forcePathStyle: true,
    });
    currentClientKey = clientKey;
  }
  return s3Client;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 100 * 1024 * 1024 }, // 100MB limit
});

function fixMojibake(value: string): string {
  if (!value) return value;
  let hasExtendedLatin1 = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0xff) return value;
    if (code >= 0x80) hasExtendedLatin1 = true;
  }
  if (!hasExtendedLatin1) return value;
  try {
    const bytes = Uint8Array.from(value, (ch) => ch.charCodeAt(0));
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes) || value;
  } catch {
    return value;
  }
}

function getMIMETypeFromExtension(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase();
  switch (ext) {
    case 'png': return 'image/png';
    case 'jpg':
    case 'jpeg': return 'image/jpeg';
    case 'gif': return 'image/gif';
    case 'webp': return 'image/webp';
    case 'svg': return 'image/svg+xml';
    case 'ico': return 'image/x-icon';
    case 'pdf': return 'application/pdf';
    case 'txt': return 'text/plain';
    case 'html': return 'text/html';
    case 'css': return 'text/css';
    case 'js': return 'application/javascript';
    case 'ts':
    case 'tsx': return 'text/typescript';
    case 'json': return 'application/json';
    case 'md': return 'text/markdown';
    case 'csv': return 'text/csv';
    case 'xml': return 'application/xml';
    case 'zip': return 'application/zip';
    case 'mp3': return 'audio/mpeg';
    case 'mp4': return 'video/mp4';
    case 'xlsx': return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    case 'docx': return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    default: return 'application/octet-stream';
  }
}

function getPublicUrlForObject(bucketName: string, key: string): string {
  const cleanBucket = sanitizeValue(bucketName);
  const defaultBucket = sanitizeValue(process.env.R2_BUCKET_NAME, '');
  const customDomain = sanitizeValue(process.env.R2_CUSTOM_DOMAIN, '');
  if (customDomain && (cleanBucket === defaultBucket || cleanBucket === customDomain)) {
    return `https://${customDomain}/${key}`;
  }
  return `/api/r2/download?bucket=${encodeURIComponent(cleanBucket)}&key=${encodeURIComponent(key)}`;
}

// Routes
const ACCESS_PASSWORD = sanitizeValue(process.env.ACCESS_PASSWORD, '');

function checkAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  if (!ACCESS_PASSWORD) {
    return next();
  }
  const clientPassword = sanitizeValue(
    (req.headers['x-access-password'] as string) || (req.query.pwd as string)
  );
  if (clientPassword !== ACCESS_PASSWORD) {
    return res.status(401).json({ error: 'Acesso não autorizado. Senha incorreta.' });
  }
  next();
}

app.use('/api/r2', checkAuth);

app.get('/api/r2/buckets', async (req, res) => {
  const defaultBucketName = sanitizeValue(process.env.R2_BUCKET_NAME, 'r2-bucket');
  res.json([
    {
      name: defaultBucketName,
      createdAt: new Date().toISOString()
    }
  ]);
});

app.get('/api/r2/objects', async (req, res) => {
  const bucketName = resolveActualBucketName(req.query.bucket as string || process.env.R2_BUCKET_NAME);
  const rawPrefix = (req.query.prefix as string) || '';
  const recursive = req.query.recursive === 'true';
  const searchTerm = (req.query.search as string) || '';
  const flat = req.query.flat === 'true';

  if (!bucketName) {
    return res.status(400).json({ error: 'É necessário informar o nome do bucket.' });
  }

  if (searchTerm) {
    try {
      await ensureBucketExists(bucketName);
      const client = getR2Client();

      const allContents: any[] = [];
      let isTruncated = true;
      let continuationToken: string | undefined = undefined;

      while (isTruncated) {
        const command: ListObjectsV2Command = new ListObjectsV2Command({
          Bucket: bucketName,
          ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
        });
        const response = await client.send(command);
        if (response.Contents) {
          allContents.push(...response.Contents);
        }
        isTruncated = !!response.IsTruncated;
        continuationToken = response.NextContinuationToken;
      }

      const items: any[] = [];
      for (const obj of allContents) {
        if (!obj.Key) continue;
        if (obj.Key.endsWith('/')) continue;

        const parts = obj.Key.split('/');
        const fileName = parts[parts.length - 1];
        const parentPath = parts.slice(0, parts.length - 1).join('/');
        items.push({
          id: obj.Key,
          name: obj.Key,
          type: 'file',
          path: obj.Key,
          parentPath: parentPath,
          size: obj.Size,
          mimeType: getMIMETypeFromExtension(fileName),
          createdAt: obj.LastModified?.toISOString() || new Date().toISOString(),
          updatedAt: obj.LastModified?.toISOString() || new Date().toISOString(),
          etag: obj.ETag,
          publicUrl: getPublicUrlForObject(bucketName, obj.Key)
        });
      }

      const normalizedTerm = fixMojibake(searchTerm).toLowerCase();
      const matchingItems = items.filter((item) => {
        const rawPath = item.path.toLowerCase();
        const fixedPath = fixMojibake(item.path).toLowerCase();
        return rawPath.includes(normalizedTerm) || fixedPath.includes(normalizedTerm);
      });

      return res.json(matchingItems);
    } catch (error: any) {
      console.error('Failed to search S3 objects:', error);
      return res.status(500).json({ error: error.message || 'Erro ao realizar busca no Cloudflare R2.' });
    }
  }

  let prefix = rawPrefix;
  if (prefix && !prefix.endsWith('/')) {
    prefix = `${prefix}/`;
  }

  if (flat) {
    try {
      await ensureBucketExists(bucketName);
      const client = getR2Client();

      const command = new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: prefix,
      });

      const response = await client.send(command);
      const items: any[] = [];

      if (response.Contents) {
        for (const obj of response.Contents) {
          if (!obj.Key) continue;
          if (obj.Key === prefix) continue;
          if (obj.Key.endsWith('/')) continue;

          const parts = obj.Key.split('/');
          const fileName = parts[parts.length - 1];
          const parentPath = parts.slice(0, parts.length - 1).join('/');

          items.push({
            id: obj.Key,
            name: obj.Key,
            type: 'file',
            path: obj.Key,
            parentPath: parentPath,
            size: obj.Size,
            mimeType: getMIMETypeFromExtension(fileName),
            createdAt: obj.LastModified?.toISOString() || new Date().toISOString(),
            updatedAt: obj.LastModified?.toISOString() || new Date().toISOString(),
            etag: obj.ETag,
            publicUrl: getPublicUrlForObject(bucketName, obj.Key)
          });
        }
      }

      return res.json(items);
    } catch (error: any) {
      console.error('Failed to list flat S3 objects:', error);
      return res.status(500).json({ error: error.message || 'Erro ao carregar objetos flat do Cloudflare R2.' });
    }
  }

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();
    
    const command = new ListObjectsV2Command({
      Bucket: bucketName,
      Prefix: recursive ? '' : prefix,
      Delimiter: recursive ? undefined : '/',
    });

    const response = await client.send(command);

    if (recursive) {
      const folderPaths = new Set<string>();
      const allContents: any[] = [];
      let isTruncated = true;
      let continuationToken: string | undefined = undefined;

      while (isTruncated) {
        const pageCommand: ListObjectsV2Command = new ListObjectsV2Command({
          Bucket: bucketName,
          Prefix: '',
          ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
        });
        const pageResponse = await client.send(pageCommand);
        if (pageResponse.Contents) {
          allContents.push(...pageResponse.Contents);
        }
        isTruncated = !!pageResponse.IsTruncated;
        continuationToken = pageResponse.NextContinuationToken;
      }

      for (const obj of allContents) {
        if (!obj.Key) continue;
        const parts = obj.Key.split('/');
        const limit = parts.length - 1;
        for (let i = 1; i <= limit; i++) {
          const folderPath = parts.slice(0, i).join('/');
          if (folderPath) {
            folderPaths.add(folderPath);
          }
        }
      }
      
      const recursiveItems = Array.from(folderPaths)
        .sort((a, b) => a.localeCompare(b))
        .map((folderPath) => {
          const parts = folderPath.split('/');
          const folderName = parts[parts.length - 1];
          const parentPath = parts.slice(0, parts.length - 1).join('/');
          return {
            id: folderPath,
            name: folderName,
            type: 'folder',
            path: folderPath,
            parentPath: parentPath,
            mimeType: 'directory',
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          };
        });
      return res.json(recursiveItems);
    }

    const items: any[] = [];

    if (response.CommonPrefixes) {
      for (const commonPrefix of response.CommonPrefixes) {
        if (!commonPrefix.Prefix) continue;
        
        const folderPath = commonPrefix.Prefix.replace(/\/$/, '');
        const parts = folderPath.split('/');
        const folderName = parts[parts.length - 1];
        const parentPath = parts.slice(0, parts.length - 1).join('/');

        items.push({
          id: folderPath,
          name: folderName,
          type: 'folder',
          path: folderPath,
          parentPath: parentPath,
          mimeType: 'directory',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString()
        });
      }
    }

    if (response.Contents) {
      for (const obj of response.Contents) {
        if (!obj.Key) continue;
        
        if (obj.Key === prefix) {
          continue;
        }

        const parts = obj.Key.split('/');
        const fileName = parts[parts.length - 1];

        if (obj.Key.endsWith('/')) {
          const folderPath = obj.Key.replace(/\/$/, '');
          const folderName = parts[parts.length - 2] || fileName;
          const parentPath = parts.slice(0, parts.length - 2).join('/');
          
          if (!items.find((i) => i.path === folderPath)) {
            items.push({
              id: folderPath,
              name: folderName,
              type: 'folder',
              path: folderPath,
              parentPath: parentPath,
              mimeType: 'directory',
              createdAt: obj.LastModified?.toISOString() || new Date().toISOString(),
              updatedAt: obj.LastModified?.toISOString() || new Date().toISOString()
            });
          }
          continue;
        }

        const parentPath = parts.slice(0, parts.length - 1).join('/');

        items.push({
          id: obj.Key,
          name: fileName,
          type: 'file',
          path: obj.Key,
          parentPath: parentPath,
          size: obj.Size,
          mimeType: getMIMETypeFromExtension(fileName),
          createdAt: obj.LastModified?.toISOString() || new Date().toISOString(),
          updatedAt: obj.LastModified?.toISOString() || new Date().toISOString(),
          etag: obj.ETag,
          publicUrl: getPublicUrlForObject(bucketName, obj.Key)
        });
      }
    }

    res.json(items);
  } catch (error: any) {
    console.error('Failed to list S3 objects:', error);
    res.status(500).json({ error: error.message || 'Erro ao comunicar com Cloudflare R2.' });
  }
});

app.get('/api/r2/download', async (req, res) => {
  const bucketName = resolveActualBucketName(req.query.bucket as string);
  const key = req.query.key as string;

  if (!bucketName || !key) {
    return res.status(400).json({ error: 'Bucket and key are required parameters.' });
  }

  try {
    const client = getR2Client();
    const command = new GetObjectCommand({
      Bucket: bucketName,
      Key: key,
    });

    const response = await client.send(command);

    if (response.ContentType) {
      res.setHeader('Content-Type', response.ContentType);
    } else {
      res.setHeader('Content-Type', getMIMETypeFromExtension(key));
    }

    if (response.ContentLength) {
      res.setHeader('Content-Length', response.ContentLength);
    }

    const fileName = key.split('/').pop() || 'file';
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(fileName)}"`);
    res.setHeader('Cache-Control', 'public, max-age=31536000');

    const stream = response.Body as any;
    if (stream?.pipe) {
      stream.pipe(res);
    } else {
      const byteArray = await response.Body?.transformToByteArray();
      if (byteArray) {
        res.write(Buffer.from(byteArray));
        res.end();
      } else {
        res.status(404).json({ error: 'File stream body is empty.' });
      }
    }
  } catch (error: any) {
    console.error('Download error:', error);
    res.status(500).json({ error: error.message || 'Falha ao baixar arquivo do R2.' });
  }
});

async function streamToBuffer(stream: any): Promise<Buffer> {
  if (!stream) return Buffer.alloc(0);
  
  if (typeof stream.transformToByteArray === 'function') {
    try {
      const arr = await stream.transformToByteArray();
      return Buffer.from(arr);
    } catch (e) {
      console.warn('[streamToBuffer] transformToByteArray falhou, tentando fallback:', e);
    }
  }

  return new Promise<Buffer>((resolve, reject) => {
    const chunks: any[] = [];
    
    if (Buffer.isBuffer(stream)) {
      return resolve(stream);
    }
    
    if (stream instanceof Uint8Array) {
      return resolve(Buffer.from(stream));
    }

    if (typeof stream.on !== 'function') {
      try {
        const runAsyncIterable = async () => {
          const parts: Uint8Array[] = [];
          for await (const chunk of stream) {
            parts.push(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk));
          }
          resolve(Buffer.concat(parts));
        };
        runAsyncIterable().catch(reject);
        return;
      } catch (err) {
        return reject(err);
      }
    }

    stream.on('data', (chunk: any) => {
      chunks.push(chunk instanceof Uint8Array ? chunk : Buffer.from(chunk));
    });
    stream.on('end', () => {
      resolve(Buffer.concat(chunks));
    });
    stream.on('error', (err: any) => {
      reject(err);
    });
  });
}

app.post('/api/r2/download-zip', async (req, res) => {
  const { bucketName: rawBucketName, paths } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);

  console.log('[ZIP DOWNLOAD] Started processing download-zip. RawBucket:', rawBucketName, 'Bucket:', bucketName, 'Paths:', paths);

  if (!bucketName || !paths || !Array.isArray(paths) || paths.length === 0) {
    return res.status(400).json({ error: 'É necessário fornecer uma lista de caminhos.' });
  }

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();

    const allFilesToZip: { key: string; nameInZip: string }[] = [];

    for (const itemPath of paths) {
      if (!itemPath) continue;

      console.log(`[ZIP DOWNLOAD] Processing itemPath: "${itemPath}"`);

      const contents: any[] = [];
      let isTruncated = true;
      let continuationToken: string | undefined = undefined;

      while (isTruncated) {
        const listCommand: any = {
          Bucket: bucketName,
          Prefix: itemPath,
        };
        if (continuationToken) {
          listCommand.ContinuationToken = continuationToken;
        }

        const listResponse = await client.send(new ListObjectsV2Command(listCommand));
        if (listResponse.Contents) {
          contents.push(...listResponse.Contents);
        }

        isTruncated = !!listResponse.IsTruncated;
        continuationToken = listResponse.NextContinuationToken;
      }

      console.log(`[ZIP DOWNLOAD] S3 returned total of ${contents.length} contents for prefix "${itemPath}"`);

      const folderPrefix = itemPath.endsWith('/') ? itemPath : `${itemPath}/`;
      const filesInFolder = contents.filter(o => o.Key && (o.Key.startsWith(folderPrefix) || o.Key === folderPrefix) && !o.Key.endsWith('/'));
      const exactFile = contents.find(o => o.Key === itemPath && !o.Key.endsWith('/'));

      console.log(`[ZIP DOWNLOAD] folderPrefix: "${folderPrefix}", filesInFolder count: ${filesInFolder.length}, exactFile: ${exactFile ? exactFile.Key : 'none'}`);

      if (filesInFolder.length > 0) {
        const pathParts = itemPath.replace(/\/$/, '').split('/');
        const folderBaseName = pathParts[pathParts.length - 1];

        for (const obj of filesInFolder) {
          if (!obj.Key) continue;
          const relativePathInFolder = obj.Key.substring(folderPrefix.length);
          const zipName = `${folderBaseName}/${relativePathInFolder}`;
          allFilesToZip.push({ key: obj.Key, nameInZip: zipName });
          console.log(`[ZIP DOWNLOAD] Added folder file to zip list: key "${obj.Key}" -> zip "${zipName}"`);
        }
      } else if (exactFile && exactFile.Key) {
        const fileName = itemPath.split('/').pop() || 'file';
        allFilesToZip.push({ key: exactFile.Key, nameInZip: fileName });
        console.log(`[ZIP DOWNLOAD] Added exact file to zip list: key "${exactFile.Key}" -> zip "${fileName}"`);
      } else {
        const hasFolderPlaceholder = contents.some(o => o.Key === itemPath || o.Key === folderPrefix);
        if (hasFolderPlaceholder || itemPath.endsWith('/')) {
          const pathParts = itemPath.replace(/\/$/, '').split('/');
          const folderBaseName = pathParts[pathParts.length - 1];
          allFilesToZip.push({ key: '', nameInZip: `${folderBaseName}/` });
          console.log(`[ZIP DOWNLOAD] Added empty folder placeholder: zip "${folderBaseName}/"`);
        } else {
          console.log(`[ZIP DOWNLOAD] No matching files or folders found for path "${itemPath}"`);
        }
      }
    }

    console.log(`[ZIP DOWNLOAD] Total files collected to ZIP: ${allFilesToZip.length}`);

    if (allFilesToZip.length === 0) {
      return res.status(404).json({ error: 'Nenhum arquivo encontrado para compactar.' });
    }

    const cachedFiles: { name: string; buffer: Buffer }[] = [];

    for (const file of allFilesToZip) {
      if (!file.key) {
        cachedFiles.push({ name: file.nameInZip, buffer: Buffer.alloc(0) });
        continue;
      }

      console.log(`[ZIP DOWNLOAD] Pre-loading S3 key "${file.key}" for ZIP...`);
      const getCommand = new GetObjectCommand({
        Bucket: bucketName,
        Key: file.key,
      });

      const fileResponse = await client.send(getCommand);
      let buffer: Buffer = Buffer.alloc(0);

      if (fileResponse.Body) {
        buffer = await streamToBuffer(fileResponse.Body);
      }

      cachedFiles.push({ name: file.nameInZip, buffer });
      console.log(`[ZIP DOWNLOAD] Successfully pre-loaded key "${file.key}" (${buffer.length} bytes)`);
    }

    const archive = new ZipArchive({ zlib: { level: 9 } });
    
    const chunks: Buffer[] = [];
    const memoryStream = new Writable({
      write(chunk, encoding, callback) {
        if (Buffer.isBuffer(chunk)) {
          chunks.push(chunk);
        } else {
          chunks.push(Buffer.from(chunk));
        }
        callback();
      }
    });

    archive.pipe(memoryStream);

    archive.on('warning', (err) => {
      console.warn('[ZIP DOWNLOAD] Archiver warning:', err);
    });

    const archivePromise = new Promise<void>((resolve, reject) => {
      archive.on('error', (err) => {
        console.error('[ZIP DOWNLOAD] Archiver error:', err);
        reject(err);
      });
      memoryStream.on('finish', () => {
        resolve();
      });
    });

    for (const e of cachedFiles) {
      archive.append(e.buffer, { name: e.name });
    }

    console.log('[ZIP DOWNLOAD] Finalizing ZIP archive in memory...');
    await archive.finalize();
    await archivePromise;

    const zipBuffer = Buffer.concat(chunks);
    console.log(`[ZIP DOWNLOAD] ZIP archive compiled successfully. Size: ${zipBuffer.length} bytes.`);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Length', zipBuffer.length);
    res.setHeader('Content-Disposition', 'attachment; filename="r2_backup.zip"');
    res.send(zipBuffer);
  } catch (error: any) {
    console.error('[ZIP DOWNLOAD] General Zip download error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: error.message || 'Erro ao gerar arquivo ZIP.' });
    }
  }
});

app.post('/api/r2/folder', async (req, res) => {
  const { bucketName: rawBucketName, parentPath, folderName } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);

  if (!bucketName || !folderName) {
    return res.status(400).json({ error: 'Bucket e nome do diretório são obrigatórios.' });
  }

  const prefix = parentPath ? `${parentPath}/` : '';
  const folderKey = `${prefix}${folderName}/`;

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();
    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: folderKey,
      Body: '',
      ContentType: 'application/x-directory',
    });

    await client.send(command);

    res.json({
      success: true,
      folder: {
        id: folderKey.replace(/\/$/, ''),
        name: folderName,
        type: 'folder',
        path: folderKey.replace(/\/$/, ''),
        parentPath: parentPath || '',
        mimeType: 'directory',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      },
    });
  } catch (error: any) {
    console.error('Create folder error:', error);
    res.status(500).json({ error: error.message || 'Não foi possível criar a pasta virtual.' });
  }
});

app.post('/api/r2/check-conflicts', async (req, res) => {
  const { bucketName: rawBucketName, paths } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);

  if (!bucketName || !Array.isArray(paths)) {
    return res.status(400).json({ error: 'Bucket e lista de caminhos são obrigatórios.' });
  }

  const normalizedPaths = paths
    .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
    .slice(0, 100);

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();

    const results = await Promise.all(
      normalizedPaths.map((targetPath) =>
        findObjectConflict(client, bucketName, targetPath, { checkFolder: true })
      )
    );

    const conflicts = results.filter(
      (item): item is ExistingObjectInfo => item !== null
    );

    res.json({ conflicts });
  } catch (error: any) {
    console.error('Check conflicts error:', error);
    res.status(500).json({ error: error.message || 'Falha ao verificar conflitos no bucket.' });
  }
});

app.post('/api/r2/upload', upload.single('file'), async (req, res) => {
  const { bucketName: rawBucketName, parentPath, conflictResolution, overwrite } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);
  const file = req.file;

  if (!bucketName) {
    return res.status(400).json({ error: 'Bucket name matches required specifications.' });
  }
  if (!file) {
    return res.status(400).json({ error: 'Nenhum arquivo enviado.' });
  }

  const cleanName = fixMojibake(file.originalname);
  const prefix = parentPath ? `${parentPath}/` : '';
  const requestedKey = `${prefix}${cleanName}`;

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();

    let finalKey = requestedKey;
    const isOverwriteConfirmed =
      conflictResolution === 'overwrite' || overwrite === 'true' || overwrite === true;
    const isKeepBoth = conflictResolution === 'keep_both';

    const existing = await findObjectConflict(client, bucketName, requestedKey, {
      checkFolder: true,
    });

    if (existing) {
      if (isKeepBoth) {
        finalKey = await resolveUniqueTargetKey(client, bucketName, requestedKey, false);
      } else if (!isOverwriteConfirmed) {
        return res.status(409).json({
          error: 'Já existe um arquivo ou pasta com este nome no destino.',
          code: 'FILE_EXISTS',
          existing,
        });
      }
    }

    const finalName = finalKey.split('/').pop() || cleanName;
    const command = new PutObjectCommand({
      Bucket: bucketName,
      Key: finalKey,
      Body: file.buffer,
      ContentType: file.mimetype || getMIMETypeFromExtension(finalName),
    });

    await client.send(command);

    res.json({
      success: true,
      file: {
        id: finalKey,
        name: finalName,
        type: 'file',
        path: finalKey,
        parentPath: parentPath || '',
        size: file.size,
        mimeType: file.mimetype || getMIMETypeFromExtension(finalName),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        publicUrl: getPublicUrlForObject(bucketName, finalKey)
      },
    });
  } catch (error: any) {
    console.error('File upload failed:', error);
    res.status(500).json({ error: error.message || 'Falha ao subir arquivo para o Cloudflare R2.' });
  }
});

app.post('/api/r2/rename', async (req, res) => {
  const { bucketName: rawBucketName, oldPath, newName, conflictResolution, overwrite } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);

  if (!bucketName || !oldPath || !newName) {
    return res.status(400).json({ error: 'Parâmetros inválidos para renomeação.' });
  }

  const trimmedNewName = String(newName).trim();
  if (!trimmedNewName || trimmedNewName.includes('/') || trimmedNewName.includes('\\')) {
    return res.status(400).json({ error: 'Nome de destino inválido.' });
  }

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();

    const listCommand = new ListObjectsV2Command({
      Bucket: bucketName,
      Prefix: oldPath,
    });
    const listResponse = await client.send(listCommand);
    const contents = listResponse.Contents || [];

    const isActuallyFolder = contents.some((item) => item.Key !== oldPath && item.Key?.startsWith(oldPath + '/')) || oldPath.endsWith('/');
    const isOverwriteConfirmed =
      conflictResolution === 'overwrite' || overwrite === true || overwrite === 'true';
    const isKeepBoth = conflictResolution === 'keep_both';

    if (isActuallyFolder) {
      const oldPrefix = oldPath.endsWith('/') ? oldPath : `${oldPath}/`;
      const parentParts = oldPrefix.replace(/\/$/, '').split('/');
      parentParts[parentParts.length - 1] = trimmedNewName;
      let newPrefix = parentParts.join('/') + '/';

      if (newPrefix === oldPrefix) {
        return res.json({ success: true, newPath: oldPrefix.replace(/\/$/, '') });
      }

      const targetCheckPath = newPrefix.replace(/\/$/, '');
      const existing = await findObjectConflict(client, bucketName, targetCheckPath, {
        checkFolder: true,
      });

      if (existing) {
        if (isKeepBoth) {
          const uniqueTarget = await resolveUniqueTargetKey(client, bucketName, targetCheckPath, true);
          newPrefix = `${uniqueTarget}/`;
        } else if (!isOverwriteConfirmed) {
          return res.status(409).json({
            error: 'Já existe um arquivo ou pasta com este nome no destino.',
            code: 'FILE_EXISTS',
            existing,
          });
        }
      }

      const objectsCommand = new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: oldPrefix,
      });
      const objectsResponse = await client.send(objectsCommand);
      const objectsToRename = objectsResponse.Contents || [];

      for (const obj of objectsToRename) {
        if (!obj.Key) continue;
        const relativeSuffix = obj.Key.substring(oldPrefix.length);
        const destinationKey = `${newPrefix}${relativeSuffix}`;

        await client.send(new CopyObjectCommand({
          Bucket: bucketName,
          CopySource: encodeURIComponent(`${bucketName}/${obj.Key}`),
          Key: destinationKey,
        }));

        await client.send(new DeleteObjectCommand({
          Bucket: bucketName,
          Key: obj.Key,
        }));
      }

      res.json({ success: true, newPath: newPrefix.replace(/\/$/, '') });
    } else {
      const parentParts = oldPath.split('/');
      parentParts[parentParts.length - 1] = trimmedNewName;
      let destinationKey = parentParts.join('/');

      if (destinationKey === oldPath) {
        return res.json({ success: true, newPath: oldPath });
      }

      const existing = await findObjectConflict(client, bucketName, destinationKey, {
        checkFolder: true,
      });

      if (existing) {
        if (isKeepBoth) {
          destinationKey = await resolveUniqueTargetKey(client, bucketName, destinationKey, false);
        } else if (!isOverwriteConfirmed) {
          return res.status(409).json({
            error: 'Já existe um arquivo ou pasta com este nome no destino.',
            code: 'FILE_EXISTS',
            existing,
          });
        }
      }

      const copyCommand = new CopyObjectCommand({
        Bucket: bucketName,
        CopySource: encodeURIComponent(`${bucketName}/${oldPath}`),
        Key: destinationKey,
      });
      await client.send(copyCommand);

      const deleteCommand = new DeleteObjectCommand({
        Bucket: bucketName,
        Key: oldPath,
      });
      await client.send(deleteCommand);

      res.json({ success: true, newPath: destinationKey });
    }
  } catch (error: any) {
    console.error('Rename error:', error);
    res.status(500).json({ error: error.message || 'Falha ao renomear item no bucket.' });
  }
});

app.post('/api/r2/copy', async (req, res) => {
  const { bucketName: rawBucketName, paths, destinationFolder } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);
  const destDir = destinationFolder || '';

  if (!bucketName || !paths || !Array.isArray(paths) || paths.length === 0) {
    return res.status(400).json({ error: 'Parâmetros inválidos para cópia.' });
  }

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();

    for (const oldPath of paths) {
      if (!oldPath) continue;

      const listCommand = new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: oldPath,
      });
      const listResponse = await client.send(listCommand);
      const contents = listResponse.Contents || [];

      const isActuallyFolder = contents.some((item) => item.Key !== oldPath && item.Key?.startsWith(oldPath + '/')) || oldPath.endsWith('/');

      if (isActuallyFolder) {
        const oldPrefix = oldPath.endsWith('/') ? oldPath : `${oldPath}/`;
        const pathParts = oldPath.replace(/\/$/, '').split('/');
        const folderName = pathParts[pathParts.length - 1];
        const oldParent = pathParts.slice(0, pathParts.length - 1).join('/');
        const isSameFolder = oldParent.replace(/\/$/, '') === destDir.replace(/\/$/, '');
        
        const newFolderName = isSameFolder ? `${folderName}_copy` : folderName;
        const newPrefix = destDir 
          ? `${destDir.replace(/\/$/, '')}/${newFolderName}/` 
          : `${newFolderName}/`;

        const objectsCommand = new ListObjectsV2Command({
          Bucket: bucketName,
          Prefix: oldPrefix,
        });
        const objectsResponse = await client.send(objectsCommand);
        const objectsToCopy = objectsResponse.Contents || [];

        for (const obj of objectsToCopy) {
          if (!obj.Key) continue;
          const relativeSuffix = obj.Key.substring(oldPrefix.length);
          const destinationKey = `${newPrefix}${relativeSuffix}`;

          await client.send(new CopyObjectCommand({
            Bucket: bucketName,
            CopySource: encodeURIComponent(`${bucketName}/${obj.Key}`),
            Key: destinationKey,
          }));
        }
      } else {
        const parts = oldPath.split('/');
        const fileName = parts[parts.length - 1];
        const oldParent = parts.slice(0, parts.length - 1).join('/');
        const isSameFolder = oldParent.replace(/\/$/, '') === destDir.replace(/\/$/, '');

        const lastDot = fileName.lastIndexOf('.');
        const nameWithoutExt = lastDot !== -1 ? fileName.substring(0, lastDot) : fileName;
        const ext = lastDot !== -1 ? fileName.substring(lastDot) : '';
        const newFileName = isSameFolder ? `${nameWithoutExt}_copy${ext}` : fileName;

        const destinationKey = destDir
          ? `${destDir.replace(/\/$/, '')}/${newFileName}`
          : newFileName;

        await client.send(new CopyObjectCommand({
          Bucket: bucketName,
          CopySource: encodeURIComponent(`${bucketName}/${oldPath}`),
          Key: destinationKey,
        }));
      }
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error('Copy/Paste error:', error);
    res.status(500).json({ error: error.message || 'Falha ao copiar/colar itens no bucket.' });
  }
});

app.post('/api/r2/delete', async (req, res) => {
  const { bucketName: rawBucketName, paths } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);

  if (!bucketName || !paths || !Array.isArray(paths)) {
    return res.status(400).json({ error: 'Parâmetro de exclusão inválido.' });
  }

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();

    const keysToDelete: string[] = [];

    for (const itemPath of paths) {
      const folderPrefix = `${itemPath}/`;
      const listCommand = new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: itemPath,
      });
      const response = await client.send(listCommand);
      const contents = response.Contents || [];

      for (const obj of contents) {
        if (obj.Key && (obj.Key === itemPath || obj.Key.startsWith(folderPrefix))) {
          keysToDelete.push(obj.Key);
        }
      }

      if (!keysToDelete.includes(itemPath)) {
        keysToDelete.push(itemPath);
      }
      const withSlash = itemPath + '/';
      if (!keysToDelete.includes(withSlash)) {
        keysToDelete.push(withSlash);
      }
    }

    const uniqueKeys = Array.from(new Set(keysToDelete)).filter(Boolean);

    if (uniqueKeys.length > 0) {
      const deleteParams = {
        Bucket: bucketName,
        Delete: {
          Objects: uniqueKeys.map((k) => ({ Key: k })),
          Quiet: true,
        },
      };

      const command = new DeleteObjectsCommand(deleteParams);
      await client.send(command);
    }

    res.json({ success: true, deletedCount: uniqueKeys.length });
  } catch (error: any) {
    console.error('Bulk deletion error:', error);
    res.status(500).json({ error: error.message || 'Falha ao deletar arquivos.' });
  }
});

app.post('/api/r2/move', async (req, res) => {
  const { bucketName: rawBucketName, paths, targetPath } = req.body;
  const bucketName = resolveActualBucketName(rawBucketName);

  if (!bucketName || !paths || !Array.isArray(paths)) {
    return res.status(400).json({ error: 'Parâmetros de movimentação íncompletos.' });
  }

  const cleanTarget = (typeof targetPath === 'string' ? targetPath : '').replace(/^\/+|\/+$/g, '');
  const destPrefix = cleanTarget ? `${cleanTarget}/` : '';

  for (const sourcePath of paths) {
    if (typeof sourcePath !== 'string' || !sourcePath.trim()) continue;
    const cleanSource = sourcePath.replace(/^\/+|\/+$/g, '');
    if (cleanTarget === cleanSource || cleanTarget.startsWith(`${cleanSource}/`)) {
      return res.status(400).json({
        error: 'Não é possível mover uma pasta para dentro de si mesma ou de suas subpastas.',
      });
    }
  }

  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();

    for (const sourcePath of paths) {
      const sourceParts = sourcePath.split('/');
      const itemName = sourceParts[sourceParts.length - 1];
      const destinationKeyName = `${destPrefix}${itemName}`;

      const listCommand = new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: sourcePath,
      });
      const listResponse = await client.send(listCommand);
      const objects = listResponse.Contents || [];

      const isFolder = objects.some((o) => o.Key !== sourcePath && o.Key?.startsWith(sourcePath + '/')) || sourcePath.endsWith('/');

      if (isFolder) {
        const oldFolderPrefix = sourcePath.endsWith('/') ? sourcePath : `${sourcePath}/`;
        const newFolderPrefix = `${destPrefix}${itemName}/`;

        for (const obj of objects) {
          if (!obj.Key) continue;
          const relativeSuffix = obj.Key.substring(oldFolderPrefix.length);
          const destKey = `${newFolderPrefix}${relativeSuffix}`;

          await client.send(new CopyObjectCommand({
            Bucket: bucketName,
            CopySource: encodeURIComponent(`${bucketName}/${obj.Key}`),
            Key: destKey,
          }));

          await client.send(new DeleteObjectCommand({
            Bucket: bucketName,
            Key: obj.Key,
          }));
        }
      } else {
        await client.send(new CopyObjectCommand({
          Bucket: bucketName,
          CopySource: encodeURIComponent(`${bucketName}/${sourcePath}`),
          Key: destinationKeyName,
        }));

        await client.send(new DeleteObjectCommand({
          Bucket: bucketName,
          Key: sourcePath,
        }));
      }
    }

    res.json({ success: true });
  } catch (error: any) {
    console.error('Move objects error:', error);
    res.status(500).json({ error: error.message || 'Falha ao movimentar arquivos.' });
  }
});

// ---------------------------------------------------------------------------
// Agent API (/api/agent/*): server-to-server access for Bruno's Muse.
// Auth: dedicated AGENT_API_KEY env var (backend only), sent as
// "X-Agent-Key: <key>" or "Authorization: Bearer <key>".
// No CORS is emitted for these routes. Deletion additionally requires
// { "confirm": true } and, by connector policy, Bruno's explicit
// confirmation in conversation before the agent calls it.
// ---------------------------------------------------------------------------

const agentRateBuckets = new Map<string, { count: number; resetAt: number }>();

function agentKeyMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function checkAgentAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
  const expected = sanitizeValue(process.env.AGENT_API_KEY, '');
  if (!expected) {
    return res.status(503).json({ error: 'Agent API não configurada (AGENT_API_KEY ausente).', code: 'AGENT_NOT_CONFIGURED' });
  }
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const provided = sanitizeValue((req.headers['x-agent-key'] as string) || bearer);
  if (!provided || !agentKeyMatches(provided, expected)) {
    return res.status(401).json({ error: 'Chave de agente inválida ou ausente.', code: 'AGENT_UNAUTHORIZED' });
  }
  // Best-effort per-instance rate limit (serverless instances are ephemeral).
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const bucket = agentRateBuckets.get(ip);
  if (!bucket || bucket.resetAt < now) {
    agentRateBuckets.set(ip, { count: 1, resetAt: now + 60_000 });
  } else if (++bucket.count > 240) {
    return res.status(429).json({ error: 'Muitas requisições do agente. Tente em instantes.', code: 'AGENT_RATE_LIMITED' });
  }
  if (req.method !== 'GET') {
    console.log(`[AGENT] ${req.method} ${req.path}`);
  }
  next();
}

function cleanAgentPath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/^\/+|\/+$/g, '').trim();
  if (clean.split('/').some((part) => part === '..' || part === '.')) return null;
  return clean;
}

function agentBucket(): string {
  return resolveActualBucketName(process.env.R2_BUCKET_NAME);
}

async function listAllAgentObjects(bucketName: string, prefix: string): Promise<any[]> {
  const client = getR2Client();
  const contents: any[] = [];
  let continuationToken: string | undefined;
  do {
    const response = await client.send(new ListObjectsV2Command({
      Bucket: bucketName,
      Prefix: prefix,
      ...(continuationToken ? { ContinuationToken: continuationToken } : {}),
    }));
    contents.push(...(response.Contents || []));
    continuationToken = response.IsTruncated ? response.NextContinuationToken : undefined;
  } while (continuationToken);
  return contents;
}

function agentFileItem(bucketName: string, obj: any) {
  const parts = String(obj.Key).split('/');
  return {
    path: obj.Key,
    name: parts[parts.length - 1],
    type: 'file',
    parentPath: parts.slice(0, -1).join('/'),
    size: obj.Size,
    mimeType: getMIMETypeFromExtension(parts[parts.length - 1]),
    updatedAt: obj.LastModified?.toISOString?.() || obj.LastModified || null,
    etag: obj.ETag,
    publicUrl: getPublicUrlForObject(bucketName, obj.Key),
  };
}

function agentConflict(res: express.Response, existing: ExistingObjectInfo) {
  return res.status(409).json({
    error: 'Já existe um arquivo ou pasta com este nome no destino.',
    code: 'FILE_EXISTS',
    existing,
  });
}

app.use('/api/agent', checkAgentAuth);

app.get('/api/agent/health', (_req, res) => {
  res.json({ ok: true, service: 'bkappi-bucket-agent', bucketConfigured: Boolean(agentBucket()) });
});

app.get('/api/agent/list', async (req, res) => {
  const bucketName = agentBucket();
  const prefix = cleanAgentPath(req.query.prefix ?? '');
  if (!bucketName || prefix === null) return res.status(400).json({ error: 'Parâmetros inválidos.' });
  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();
    const listPrefix = prefix ? `${prefix}/` : '';
    const response = await client.send(new ListObjectsV2Command({
      Bucket: bucketName, Prefix: listPrefix, Delimiter: '/',
    }));
    const folders = (response.CommonPrefixes || [])
      .map((cp: any) => String(cp.Prefix || '').replace(/\/$/, ''))
      .filter(Boolean)
      .map((folderPath: string) => ({
        path: folderPath,
        name: folderPath.split('/').pop(),
        type: 'folder',
        parentPath: folderPath.split('/').slice(0, -1).join('/'),
      }));
    const files = (response.Contents || [])
      .filter((obj: any) => obj.Key && obj.Key !== listPrefix && !obj.Key.endsWith('/'))
      .map((obj: any) => agentFileItem(bucketName, obj));
    res.json({ prefix, folders, files });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Falha ao listar objetos.' });
  }
});

app.get('/api/agent/tree', async (req, res) => {
  const bucketName = agentBucket();
  const prefix = cleanAgentPath(req.query.prefix ?? '');
  if (!bucketName || prefix === null) return res.status(400).json({ error: 'Parâmetros inválidos.' });
  try {
    await ensureBucketExists(bucketName);
    const contents = await listAllAgentObjects(bucketName, prefix ? `${prefix}/` : '');
    const folderPaths = new Set<string>();
    const files: any[] = [];
    for (const obj of contents) {
      if (!obj.Key) continue;
      const parts = obj.Key.split('/');
      for (let i = 1; i < parts.length; i++) folderPaths.add(parts.slice(0, i).join('/'));
      if (!obj.Key.endsWith('/')) files.push(agentFileItem(bucketName, obj));
    }
    res.json({
      prefix,
      folders: Array.from(folderPaths).sort().map((path) => ({ path, name: path.split('/').pop(), type: 'folder' })),
      files,
    });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Falha ao montar a árvore.' });
  }
});

app.get('/api/agent/search', async (req, res) => {
  const bucketName = agentBucket();
  const term = fixMojibake(String(req.query.q || '')).toLowerCase();
  if (!bucketName || !term) return res.status(400).json({ error: 'Informe q com o termo de busca.' });
  try {
    await ensureBucketExists(bucketName);
    const contents = await listAllAgentObjects(bucketName, '');
    const results = contents
      .filter((obj: any) => obj.Key && !obj.Key.endsWith('/'))
      .filter((obj: any) => obj.Key.toLowerCase().includes(term) || fixMojibake(obj.Key).toLowerCase().includes(term))
      .map((obj: any) => agentFileItem(bucketName, obj));
    res.json({ query: req.query.q, results });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Falha na busca.' });
  }
});

app.get('/api/agent/metadata', async (req, res) => {
  const bucketName = agentBucket();
  const targetPath = cleanAgentPath(req.query.path ?? '');
  if (!bucketName || !targetPath) return res.status(400).json({ error: 'Informe path.' });
  try {
    await ensureBucketExists(bucketName);
    const existing = await findObjectConflict(getR2Client(), bucketName, targetPath, { checkFolder: true });
    if (!existing) return res.status(404).json({ error: 'Item não encontrado.', code: 'NOT_FOUND' });
    res.json({ ...existing, publicUrl: existing.type === 'file' ? getPublicUrlForObject(bucketName, targetPath) : null });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Falha ao ler metadados.' });
  }
});

app.get('/api/agent/public-url', (req, res) => {
  const bucketName = agentBucket();
  const targetPath = cleanAgentPath(req.query.path ?? '');
  if (!bucketName || !targetPath) return res.status(400).json({ error: 'Informe path.' });
  res.json({ path: targetPath, publicUrl: getPublicUrlForObject(bucketName, targetPath) });
});

app.post('/api/agent/folder', async (req, res) => {
  const bucketName = agentBucket();
  const targetPath = cleanAgentPath(req.body?.path ?? '');
  if (!bucketName || !targetPath) return res.status(400).json({ error: 'Informe path da pasta.' });
  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();
    const existing = await findObjectConflict(client, bucketName, targetPath, { checkFolder: true });
    if (existing) return agentConflict(res, existing);
    await client.send(new PutObjectCommand({
      Bucket: bucketName, Key: `${targetPath}/`, Body: '', ContentType: 'application/x-directory',
    }));
    res.status(201).json({ success: true, folder: { path: targetPath, name: targetPath.split('/').pop(), type: 'folder' } });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Falha ao criar pasta.' });
  }
});

async function agentPutFile(
  res: express.Response,
  bucketName: string,
  requestedKey: string,
  body: Buffer,
  contentType: string,
  overwrite: boolean,
  keepBoth: boolean,
) {
  const client = getR2Client();
  let finalKey = requestedKey;
  const existing = await findObjectConflict(client, bucketName, requestedKey, { checkFolder: true });
  if (existing) {
    if (keepBoth) {
      finalKey = await resolveUniqueTargetKey(client, bucketName, requestedKey, false);
    } else if (!overwrite) {
      return agentConflict(res, existing);
    }
  }
  await client.send(new PutObjectCommand({
    Bucket: bucketName, Key: finalKey, Body: body, ContentType: contentType,
  }));
  const name = finalKey.split('/').pop() || finalKey;
  return res.status(201).json({
    success: true,
    file: {
      path: finalKey, name, type: 'file',
      parentPath: finalKey.split('/').slice(0, -1).join('/'),
      size: body.length, mimeType: contentType,
      publicUrl: getPublicUrlForObject(bucketName, finalKey),
    },
  });
}

app.post('/api/agent/upload', upload.single('file'), async (req, res) => {
  const bucketName = agentBucket();
  const parentPath = cleanAgentPath(req.body?.parentPath ?? '');
  if (!bucketName || parentPath === null || !req.file) {
    return res.status(400).json({ error: 'Envie file (multipart) e parentPath opcional.' });
  }
  try {
    await ensureBucketExists(bucketName);
    const cleanName = fixMojibake(req.file.originalname);
    const requestedKey = parentPath ? `${parentPath}/${cleanName}` : cleanName;
    return await agentPutFile(
      res, bucketName, requestedKey, req.file.buffer,
      req.file.mimetype || getMIMETypeFromExtension(cleanName),
      req.body?.overwrite === true || req.body?.overwrite === 'true',
      req.body?.keepBoth === true || req.body?.keepBoth === 'true',
    );
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Falha no upload.' });
  }
});

app.post('/api/agent/create-file', async (req, res) => {
  const bucketName = agentBucket();
  const targetPath = cleanAgentPath(req.body?.path ?? '');
  const content = req.body?.content;
  if (!bucketName || !targetPath || typeof content !== 'string') {
    return res.status(400).json({ error: 'Informe path e content (texto).' });
  }
  try {
    await ensureBucketExists(bucketName);
    const encoding = req.body?.encoding === 'base64' ? 'base64' : 'utf8';
    return await agentPutFile(
      res, bucketName, targetPath, Buffer.from(content, encoding),
      String(req.body?.contentType || getMIMETypeFromExtension(targetPath)),
      req.body?.overwrite === true,
      req.body?.keepBoth === true,
    );
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Falha ao criar arquivo.' });
  }
});

async function agentTransfer(
  res: express.Response,
  sources: string[],
  destinationFor: (source: string) => string,
  mode: 'copy' | 'move',
  overwrite: boolean,
) {
  const bucketName = agentBucket();
  const client = getR2Client();
  await ensureBucketExists(bucketName);
  // Plan first: resolve every object and destination, and refuse the whole
  // batch on any conflict before writing anything.
  const plan: { sourceKey: string; destinationKey: string }[] = [];
  for (const source of sources) {
    const destination = destinationFor(source);
    if (destination === source) continue;
    if (destination.startsWith(`${source}/`)) {
      return res.status(400).json({ error: 'Não é possível mover/copiar uma pasta para dentro de si mesma.' });
    }
    const contents = await listAllAgentObjects(bucketName, source);
    const exact = contents.filter((o: any) => o.Key === source);
    const children = contents.filter((o: any) => o.Key?.startsWith(`${source}/`));
    if (exact.length === 0 && children.length === 0) {
      return res.status(404).json({ error: `Item não encontrado: ${source}`, code: 'NOT_FOUND' });
    }
    const existing = await findObjectConflict(client, bucketName, destination, { checkFolder: true });
    if (existing && !overwrite) return agentConflict(res, existing);
    for (const obj of [...exact, ...children]) {
      plan.push({
        sourceKey: obj.Key,
        destinationKey: obj.Key === source ? destination : `${destination}${obj.Key.substring(source.length)}`,
      });
    }
  }
  for (const step of plan) {
    await client.send(new CopyObjectCommand({
      Bucket: bucketName,
      CopySource: encodeURIComponent(`${bucketName}/${step.sourceKey}`),
      Key: step.destinationKey,
    }));
    if (mode === 'move') {
      await client.send(new DeleteObjectCommand({ Bucket: bucketName, Key: step.sourceKey }));
    }
  }
  return res.json({ success: true, mode, transferred: plan.length, items: plan });
}

function cleanAgentPaths(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 100) return null;
  const cleaned = value.map((v) => cleanAgentPath(v));
  if (cleaned.some((v) => !v)) return null;
  return cleaned as string[];
}

app.post('/api/agent/rename', async (req, res) => {
  const oldPath = cleanAgentPath(req.body?.oldPath ?? '');
  const newName = String(req.body?.newName || '').trim();
  if (!oldPath || !newName || newName.includes('/') || newName.includes('\\')) {
    return res.status(400).json({ error: 'Informe oldPath e newName válido.' });
  }
  const parent = oldPath.split('/').slice(0, -1).join('/');
  const destination = parent ? `${parent}/${newName}` : newName;
  try {
    return await agentTransfer(res, [oldPath], () => destination, 'move', req.body?.overwrite === true);
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Falha ao renomear.' });
  }
});

app.post('/api/agent/move', async (req, res) => {
  const paths = cleanAgentPaths(req.body?.paths);
  const targetPath = cleanAgentPath(req.body?.targetPath ?? '');
  if (!paths || targetPath === null) return res.status(400).json({ error: 'Informe paths e targetPath.' });
  try {
    return await agentTransfer(
      res, paths,
      (source) => (targetPath ? `${targetPath}/${source.split('/').pop()}` : String(source.split('/').pop())),
      'move', req.body?.overwrite === true,
    );
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Falha ao mover.' });
  }
});

app.post('/api/agent/copy', async (req, res) => {
  const paths = cleanAgentPaths(req.body?.paths);
  const destinationFolder = cleanAgentPath(req.body?.destinationFolder ?? '');
  if (!paths || destinationFolder === null) return res.status(400).json({ error: 'Informe paths e destinationFolder.' });
  try {
    return await agentTransfer(
      res, paths,
      (source) => (destinationFolder ? `${destinationFolder}/${source.split('/').pop()}` : String(source.split('/').pop())),
      'copy', req.body?.overwrite === true,
    );
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Falha ao copiar.' });
  }
});

app.post('/api/agent/delete', async (req, res) => {
  const bucketName = agentBucket();
  const paths = cleanAgentPaths(req.body?.paths);
  if (!bucketName || !paths) return res.status(400).json({ error: 'Informe paths.' });
  if (req.body?.confirm !== true) {
    return res.status(400).json({
      error: 'Exclusão exige confirm: true e confirmação explícita do Bruno na conversa.',
      code: 'DELETE_CONFIRMATION_REQUIRED',
    });
  }
  try {
    await ensureBucketExists(bucketName);
    const client = getR2Client();
    const keys = new Set<string>();
    for (const itemPath of paths) {
      const contents = await listAllAgentObjects(bucketName, itemPath);
      for (const obj of contents) {
        if (obj.Key === itemPath || obj.Key?.startsWith(`${itemPath}/`)) keys.add(obj.Key);
      }
    }
    const uniqueKeys = Array.from(keys);
    if (uniqueKeys.length > 0) {
      await client.send(new DeleteObjectsCommand({
        Bucket: bucketName,
        Delete: { Objects: uniqueKeys.map((k) => ({ Key: k })), Quiet: true },
      }));
    }
    console.log(`[AGENT] delete ${uniqueKeys.length} object(s)`);
    res.json({ success: true, deletedCount: uniqueKeys.length, deleted: uniqueKeys });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Falha ao excluir.' });
  }
});


// Diagnostic Endpoint
app.get('/api/test-r2', async (req, res) => {
  const accessKeyId = sanitizeValue(process.env.R2_ACCESS_KEY_ID, '');
  const endpoint = sanitizeValue(process.env.R2_ENDPOINT, '');
  const bucket = resolveActualBucketName(process.env.R2_BUCKET_NAME || '');

  const diagnostics: any = {
    env_keys: {
      R2_ACCESS_KEY_ID: accessKeyId ? `${accessKeyId.substring(0, 4)}... (len: ${accessKeyId.length})` : 'MISSING',
      R2_ENDPOINT: endpoint,
      R2_BUCKET_NAME: bucket,
    },
    fetches: {},
  };

  try {
    const rootRes = await fetch(endpoint, { method: 'GET' });
    const rootBody = await rootRes.text();
    diagnostics.fetches.root = {
      status: rootRes.status,
      statusText: rootRes.statusText,
      headers: Object.fromEntries(rootRes.headers.entries()),
      bodySnippet: rootBody.substring(0, 500),
    };
  } catch (err: any) {
    diagnostics.fetches.root = { error: err.message || err };
  }

  try {
    const bucketUrl = `${endpoint.replace(/\/$/, '')}/${bucket}`;
    const bucketRes = await fetch(bucketUrl, { method: 'GET' });
    const bucketBody = await bucketRes.text();
    diagnostics.fetches.bucket = {
      url: bucketUrl,
      status: bucketRes.status,
      statusText: bucketRes.statusText,
      headers: Object.fromEntries(bucketRes.headers.entries()),
      bodySnippet: bucketBody.substring(0, 500),
    };
  } catch (err: any) {
    diagnostics.fetches.bucket = { error: err.message || err };
  }

  res.json(diagnostics);
});

// Start Server for local development (not Vercel Serverless or test environment)
if (!process.env.VERCEL && process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`Backend Server executing live on http://localhost:${PORT}`);
  });
}

export default app;
