/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useNavigationStore } from '../../stores/navigationStore';
import { ConflictResolution } from '../../types';
import { executeUploadEntries } from '../../utils/uploadExecutor';
import ConflictResolutionModal from '../../components/ConflictResolutionModal';

export default function UploadConflictModal() {
  const queryClient = useQueryClient();
  const {
    pendingUploadBatch,
    setPendingUploadBatch,
    closeDialog,
  } = useNavigationStore();

  if (!pendingUploadBatch || pendingUploadBatch.conflicts.length === 0) {
    return null;
  }

  const { readyToUpload, conflicts, currentIndex } = pendingUploadBatch;
  const currentConflict = conflicts[currentIndex];
  if (!currentConflict) {
    return null;
  }

  const handleResolve = async (resolution: ConflictResolution, applyToAll: boolean) => {
    const endIndex = applyToAll ? conflicts.length : currentIndex + 1;
    const nextReady = [...readyToUpload];

    for (let i = currentIndex; i < endIndex; i++) {
      if (resolution !== 'cancel') {
        nextReady.push({
          ...conflicts[i].entry,
          conflictResolution: resolution,
        });
      }
    }

    if (endIndex < conflicts.length) {
      setPendingUploadBatch({
        readyToUpload: nextReady,
        conflicts,
        currentIndex: endIndex,
      });
      return;
    }

    setPendingUploadBatch(null);
    closeDialog();
    if (nextReady.length > 0) {
      await executeUploadEntries(nextReady, queryClient);
    }
  };

  const handleCancelAll = () => {
    setPendingUploadBatch(null);
    closeDialog();
  };

  return (
    <ConflictResolutionModal
      conflict={currentConflict.comparison}
      currentIndex={currentIndex}
      totalCount={conflicts.length}
      onResolve={handleResolve}
      onCancelAll={handleCancelAll}
    />
  );
}
