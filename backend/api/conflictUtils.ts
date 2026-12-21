/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  S3Client,
  HeadObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';

export type ConflictResolution = 'overwrite' | 'keep_both' | 'cancel';

export interface ExistingObjectInfo {
  path: string;
  name: string;
  type: 'file' | 'folder';
  size?: number;
  updatedAt: string;
}

export function buildSuffixedName(
  name: string,
  index: number,
  isFolder: boolean = false
): string {
  if (isFolder) {
    return `${name} (${index})`;
  }
  const lastDot = name.lastIndexOf('.');
  if (lastDot > 0) {
    return `${name.slice(0, lastDot)} (${index})${name.slice(lastDot)}`;
  }
  return `${name} (${index})`;
}

function isNotFoundError(err: any): boolean {
  const status = err?.$metadata?.httpStatusCode;
  return (
    status === 404 ||
    err?.name === 'NotFound' ||
    err?.name === 'NoSuchKey' ||
    err?.Code === 'NotFound' ||
    err?.Code === 'NoSuchKey'
  );
}

export async function findObjectConflict(
  client: S3Client,
  bucketName: string,
  targetPath: string,
  options: { checkFolder?: boolean } = {}
): Promise<ExistingObjectInfo | null> {
  const cleanTarget = targetPath.replace(/^\/+|\/+$/g, '');
  if (!cleanTarget) return null;

  const baseName = cleanTarget.split('/').pop() || cleanTarget;

  try {
    const head = await client.send(
      new HeadObjectCommand({
        Bucket: bucketName,
        Key: cleanTarget,
      })
    );

    return {
      path: cleanTarget,
      name: baseName,
      type: 'file',
      size: head.ContentLength ?? 0,
      updatedAt: head.LastModified
        ? head.LastModified.toISOString()
        : new Date().toISOString(),
    };
  } catch (err: any) {
    if (!isNotFoundError(err)) {
      throw err;
    }
  }

  if (options.checkFolder !== false) {
    const folderPrefix = `${cleanTarget}/`;
    const listRes = await client.send(
      new ListObjectsV2Command({
        Bucket: bucketName,
        Prefix: folderPrefix,
        MaxKeys: 100,
      })
    );

    const hasContents = (listRes.Contents?.length ?? 0) > 0;
    const hasPrefixes = (listRes.CommonPrefixes?.length ?? 0) > 0;

    if (hasContents || hasPrefixes) {
      const contents = listRes.Contents || [];
      const totalSize = contents.reduce((sum, obj) => sum + (obj.Size ?? 0), 0);
      const timestamps = contents
        .map((obj) => (obj.LastModified ? obj.LastModified.getTime() : 0))
        .filter((t) => t > 0);
      const latestUpdatedAt =
        timestamps.length > 0
          ? new Date(Math.max(...timestamps)).toISOString()
          : new Date().toISOString();

      return {
        path: cleanTarget,
        name: baseName,
        type: 'folder',
        size: contents.length > 0 ? totalSize : undefined,
        updatedAt: latestUpdatedAt,
      };
    }
  }

  return null;
}

export async function resolveUniqueTargetKey(
  client: S3Client,
  bucketName: string,
  targetPath: string,
  isFolder: boolean = false
): Promise<string> {
  const cleanTarget = targetPath.replace(/^\/+|\/+$/g, '');
  const parts = cleanTarget.split('/');
  const baseName = parts.pop() || cleanTarget;
  const parentPrefix = parts.join('/');

  for (let index = 1; index <= 1000; index++) {
    const candidateName = buildSuffixedName(baseName, index, isFolder);
    const candidatePath = parentPrefix
      ? `${parentPrefix}/${candidateName}`
      : candidateName;

    const existing = await findObjectConflict(client, bucketName, candidatePath, {
      checkFolder: true,
    });
    if (!existing) {
      return candidatePath;
    }
  }

  throw new Error('Não foi possível gerar um nome único disponível.');
}
