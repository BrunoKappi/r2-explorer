/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { QueryClient } from '@tanstack/react-query';
import { useNavigationStore } from '../stores/navigationStore';
import { r2Service } from '../services/r2Service';
import { UploadItem } from './fileUtils';
import { invalidateBucketQueries } from './queryInvalidation';
import i18n from '../i18n/config';
import {
  getUploadTargetPaths,
  partitionUploadConflicts,
  ResolvedUploadEntry,
} from './conflictUtils';

export async function executeUploadEntries(
  entries: ResolvedUploadEntry[],
  queryClient: QueryClient
): Promise<void> {
  if (entries.length === 0) return;

  const { addUpload, updateUploadProgress, showToast } = useNavigationStore.getState();

  let successCount = 0;
  let failureCount = 0;

  const uploadPromises = entries.map(async (entry) => {
    const uploadId = 'up-' + Math.random().toString(36).substring(2, 11);

    addUpload({
      id: uploadId,
      name: entry.item.relativePath,
      size: entry.item.file.size,
      progress: 0,
      status: 'uploading',
    });

    try {
      await r2Service.uploadObject(
        entry.targetParentPath,
        entry.item.file,
        (progress) => {
          updateUploadProgress(uploadId, progress, 'uploading');
        },
        entry.conflictResolution
          ? { conflictResolution: entry.conflictResolution }
          : undefined
      );
      updateUploadProgress(uploadId, 100, 'completed');
      successCount += 1;
    } catch (err) {
      console.error('File upload failed:', err);
      updateUploadProgress(uploadId, 0, 'failed');
      failureCount += 1;
    }
  });

  await Promise.all(uploadPromises);

  invalidateBucketQueries(queryClient);
  if (failureCount > 0 && successCount === 0) {
    showToast(i18n.t('toasts.uploadError'), 'error');
  } else if (failureCount > 0) {
    showToast(`${i18n.t('toasts.uploadError')} (${failureCount}/${entries.length})`, 'error');
  } else if (successCount > 0) {
    showToast(i18n.t('toasts.uploadSuccess'), 'success');
  }
}

export async function startUploadWithConflictCheck(
  uploadItems: UploadItem[],
  currentPath: string,
  queryClient: QueryClient
): Promise<void> {
  if (uploadItems.length === 0) return;

  const {
    setSkippedUploads,
    clearSkippedUploads,
    setPendingUploadBatch,
    openDialog,
  } = useNavigationStore.getState();

  let itemsToProcess = uploadItems;
  if (uploadItems.length > 100) {
    setSkippedUploads(uploadItems.length - 100, uploadItems.length);
    itemsToProcess = uploadItems.slice(0, 100);
  } else {
    clearSkippedUploads();
  }

  const targetPaths = itemsToProcess.map(
    (item) => getUploadTargetPaths(item.relativePath, currentPath).targetPath
  );

  const existingConflicts = await r2Service.checkConflicts(targetPaths);
  const { readyToUpload, conflicts } = partitionUploadConflicts(
    itemsToProcess,
    currentPath,
    existingConflicts
  );

  if (conflicts.length === 0) {
    await executeUploadEntries(readyToUpload, queryClient);
    return;
  }

  setPendingUploadBatch({
    readyToUpload,
    conflicts,
    currentIndex: 0,
  });
  openDialog('upload_conflict');
}
