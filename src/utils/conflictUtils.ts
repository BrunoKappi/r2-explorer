/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  ConflictComparisonItem,
  ConflictExistingInfo,
  ConflictResolution,
} from '../types';
import { UploadItem } from './fileUtils';

export interface ResolvedUploadEntry {
  item: UploadItem;
  targetParentPath: string;
  targetPath: string;
  conflictResolution?: Exclude<ConflictResolution, 'cancel'>;
}

export function getUploadTargetPaths(
  relativePath: string,
  currentPath: string
): { targetParentPath: string; targetPath: string; fileName: string } {
  const normalizedRel = relativePath.replace(/^\/+/, '');
  const parts = normalizedRel.split('/');
  const fileName = parts[parts.length - 1] || normalizedRel;
  const fileParentRelPath = parts.slice(0, parts.length - 1).join('/');
  const targetParentPath = currentPath
    ? fileParentRelPath
      ? `${currentPath}/${fileParentRelPath}`
      : currentPath
    : fileParentRelPath;
  const targetPath = targetParentPath ? `${targetParentPath}/${fileName}` : fileName;

  return { targetParentPath, targetPath, fileName };
}

export function partitionUploadConflicts(
  items: UploadItem[],
  currentPath: string,
  existingList: ConflictExistingInfo[]
): {
  readyToUpload: ResolvedUploadEntry[];
  conflicts: Array<{
    entry: ResolvedUploadEntry;
    comparison: ConflictComparisonItem;
  }>;
} {
  const existingByPath = new Map<string, ConflictExistingInfo>();
  for (const existing of existingList) {
    existingByPath.set(existing.path, existing);
  }

  const readyToUpload: ResolvedUploadEntry[] = [];
  const conflicts: Array<{
    entry: ResolvedUploadEntry;
    comparison: ConflictComparisonItem;
  }> = [];

  items.forEach((item, index) => {
    const { targetParentPath, targetPath, fileName } = getUploadTargetPaths(
      item.relativePath,
      currentPath
    );

    const entry: ResolvedUploadEntry = {
      item,
      targetParentPath,
      targetPath,
    };

    const existing = existingByPath.get(targetPath);
    if (existing) {
      conflicts.push({
        entry,
        comparison: {
          id: `conflict-${index}-${targetPath}`,
          targetPath,
          existing,
          incoming: {
            name: fileName,
            type: 'file',
            size: item.file.size,
            updatedAt: new Date(item.file.lastModified || Date.now()).toISOString(),
          },
        },
      });
    } else {
      readyToUpload.push(entry);
    }
  });

  return { readyToUpload, conflicts };
}

export function formatConflictDate(isoDate?: string): string {
  if (!isoDate) return '—';
  const date = new Date(isoDate);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString();
}
