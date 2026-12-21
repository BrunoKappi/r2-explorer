/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useMemo } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { FolderSymlink, X, Database, Folder, AlertTriangle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigationStore } from '../../stores/navigationStore';
import { r2Service } from '../../services/r2Service';
import { invalidateBucketQueries } from '../../utils/queryInvalidation';
import Backdrop from '../../components/Backdrop';
import {
  canConfirmMove,
  formatMoveOriginSummary,
  getMoveDestinationPaths,
  isSelfOrDescendantTarget,
} from './moveUtils';

interface MoveModalProps {
  targetPaths?: string[];
}

export default function MoveModal({ targetPaths: targetPathsProp }: MoveModalProps = {}) {
  const { t } = useTranslation();
  const { closeDialog, activeDialogTargets: storeTargets, currentPath, clearSelection, activeBucketName, showToast } = useNavigationStore();
  const activeDialogTargets = targetPathsProp ?? storeTargets;
  const queryClient = useQueryClient();
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [filterQuery, setFilterQuery] = useState('');

  // Fetch all existing directories (always fresh when modal opens)
  const { data: folders = [], isLoading } = useQuery({
    queryKey: ['folders-tree', activeBucketName],
    queryFn: () => r2Service.getAllFolders(),
    staleTime: 0,
    refetchOnMount: 'always',
  });

  const targetsCount = activeDialogTargets.length;
  const isMulti = targetsCount > 1;

  const destinationPaths = useMemo(() => {
    if (selectedFolderId === null) return [];
    return getMoveDestinationPaths(activeDialogTargets, selectedFolderId);
  }, [activeDialogTargets, selectedFolderId]);

  const isSelfMove = useMemo(() => {
    if (selectedFolderId === null) return false;
    return isSelfOrDescendantTarget(selectedFolderId, activeDialogTargets);
  }, [activeDialogTargets, selectedFolderId]);

  const { data: destinationConflicts = [] } = useQuery({
    queryKey: ['move-conflicts', activeBucketName, selectedFolderId, destinationPaths],
    queryFn: () => r2Service.checkConflicts(destinationPaths),
    enabled: selectedFolderId !== null && !isSelfMove && destinationPaths.length > 0,
    staleTime: 0,
  });

  const mutation = useMutation({
    mutationFn: async () => {
      if (selectedFolderId === null) {
        throw new Error(t('modals.move.selectDestination'));
      }
      if (isSelfOrDescendantTarget(selectedFolderId, activeDialogTargets)) {
        throw new Error(t('modals.move.selfMoveBlocked'));
      }
      return r2Service.moveObjects(activeDialogTargets, selectedFolderId);
    },
    onSuccess: () => {
      invalidateBucketQueries(queryClient);
      showToast(t('toasts.moveSuccess'), 'success');
      clearSelection();
      closeDialog();
    },
    onError: (err: any) => {
      const message = err?.message || 'Failed to move objects to selected folder.';
      setError(message);
      showToast(message, 'error');
    }
  });

  const handleMove = () => {
    setError('');
    if (selectedFolderId === null) {
      setError(t('modals.move.selectDestination'));
      return;
    }
    if (isSelfMove) {
      setError(t('modals.move.selfMoveBlocked'));
      return;
    }
    mutation.mutate();
  };

  const getFolderDepth = (path: string) => {
    if (!path) return 0;
    return path.split('/').length;
  };

  const filteredFolders = folders.filter((folder) =>
    folder.name.toLowerCase().includes(filterQuery.toLowerCase()) ||
    folder.path.toLowerCase().includes(filterQuery.toLowerCase())
  );

  const originDisplay = formatMoveOriginSummary(activeDialogTargets);
  const destinationDisplay =
    selectedFolderId === null
      ? t('modals.move.selectDestination')
      : selectedFolderId === ''
        ? t('modals.move.rootNode', { bucketName: activeBucketName || 'bkappi' })
        : `${selectedFolderId}/`;

  const confirmEnabled = canConfirmMove(
    selectedFolderId,
    activeDialogTargets,
    isLoading,
    mutation.isPending
  );

  return (
    <Backdrop onClose={closeDialog}>
      <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/40">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
          <FolderSymlink size={15} className="text-zinc-500 dark:text-zinc-400" />
          {t('modals.move.title')}
        </h3>
        <button onClick={closeDialog} className="text-zinc-400 hover:text-zinc-650 dark:hover:text-zinc-200 rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer transition-colors text-zinc-400 dark:text-zinc-500">
          <X size={15} />
        </button>
      </div>

      <div className="p-5 flex flex-col gap-4 text-xs font-sans">
        <p className="text-zinc-500 dark:text-zinc-300 leading-snug p-0.5">
          {isMulti 
            ? t('modals.move.targetsText_other', { count: targetsCount }) 
            : t('modals.move.targetsText_one')
          }
        </p>

        {/* Real-time Folder Search/Filter Field */}
        <div className="flex flex-col gap-1.5">
          <input
            type="text"
            placeholder={t('modals.move.filterPlaceholder')}
            value={filterQuery}
            onChange={(e) => setFilterQuery(e.target.value)}
            className="h-8.5 px-3 bg-white dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 hover:border-zinc-300 dark:hover:border-zinc-700 focus:border-zinc-400 dark:focus:border-zinc-600 focus:outline-hidden text-xs rounded-md transition-all placeholder-zinc-400 dark:placeholder-zinc-500 text-zinc-800 dark:text-zinc-150"
          />
        </div>

        {isLoading ? (
          <div className="py-6 flex justify-center items-center">
            <div className="w-5 h-5 rounded-full border-2 border-zinc-200 border-t-zinc-900 dark:border-t-zinc-200 animate-spin"></div>
          </div>
        ) : (
          <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg max-h-48 overflow-y-auto divide-y divide-zinc-100 dark:divide-zinc-800/60 select-none bg-zinc-50/30 dark:bg-zinc-950/10 scrollbar-thin">
            {/* Root folder Option (not pre-selected) */}
            <label
              onClick={() => {
                setError('');
                setSelectedFolderId('');
              }}
              className={`flex items-center justify-between px-3.5 py-2.5 cursor-pointer text-xs transition-colors ${
                selectedFolderId === '' 
                  ? 'bg-zinc-100/80 dark:bg-zinc-800 font-semibold text-zinc-950 dark:text-zinc-50' 
                  : 'hover:bg-zinc-50 dark:hover:bg-zinc-800/30 text-zinc-700 dark:text-zinc-200'
              }`}
            >
              <span className="flex items-center gap-2">
                <Database size={13} className="text-zinc-400 dark:text-zinc-300" />
                <span className="font-semibold text-zinc-800 dark:text-zinc-100">
                  {t('modals.move.rootNode', { bucketName: activeBucketName || 'bkappi' })}
                </span>
              </span>
              <input
                type="radio"
                name="target_folder"
                checked={selectedFolderId === ''}
                readOnly
                className="accent-zinc-900 dark:accent-zinc-100 w-3.5 h-3.5"
              />
            </label>

            {/* List directories recursively */}
            {filteredFolders.length === 0 ? (
              <div className="py-3 px-4 text-center text-[11px] text-zinc-450 dark:text-zinc-450 font-normal">
                {filterQuery ? 'Nenhuma pasta correspondente encontrada.' : 'No other folders available in the bucket.'}
              </div>
            ) : (
              filteredFolders.map((folder) => {
                const depth = getFolderDepth(folder.path);
                const isItemParentMove = isSelfOrDescendantTarget(folder.path, activeDialogTargets);
                return (
                  <label
                    key={folder.path}
                    onClick={() => {
                      if (!isItemParentMove) {
                        setError('');
                        setSelectedFolderId(folder.path);
                      }
                    }}
                    className={`flex items-center justify-between px-3 py-2 text-xs transition-colors ${
                      isItemParentMove 
                        ? 'opacity-35 cursor-not-allowed bg-zinc-100/40 dark:bg-zinc-900/60 text-zinc-400 dark:text-zinc-500 font-medium' 
                        : 'cursor-pointer'
                    } ${
                      selectedFolderId === folder.path 
                        ? 'bg-zinc-100 dark:bg-zinc-800 font-bold text-zinc-950 dark:text-white' 
                        : 'hover:bg-zinc-50/90 dark:hover:bg-zinc-800/50 text-zinc-700 dark:text-zinc-100'
                    }`}
                    style={{ paddingLeft: `${depth * 14 + 14}px` }}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <Folder size={13} className="text-zinc-400 dark:text-zinc-300 shrink-0" />
                      <span className="truncate pr-2">{folder.name}</span>
                    </span>
                    {!isItemParentMove && (
                      <input
                        type="radio"
                        name="target_folder"
                        checked={selectedFolderId === folder.path}
                        readOnly
                        className="accent-zinc-900 dark:accent-zinc-100 w-3.5 h-3.5 shrink-0"
                      />
                    )}
                  </label>
                );
              })
            )}
          </div>
        )}

        {/* Origin & Destination Summary */}
        <div className="rounded-lg border border-zinc-200/80 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40 p-2.5 flex flex-col gap-1 text-[11px]">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-zinc-500 dark:text-zinc-400 shrink-0">
              {t('modals.move.origin')}:
            </span>
            <span className="font-mono text-zinc-800 dark:text-zinc-200 truncate" title={activeDialogTargets.join(', ')}>
              {originDisplay}
            </span>
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-semibold text-zinc-500 dark:text-zinc-400 shrink-0">
              {t('modals.move.destination')}:
            </span>
            <span
              className={`font-mono truncate ${
                selectedFolderId === null
                  ? 'text-zinc-400 dark:text-zinc-500 italic font-sans'
                  : 'text-zinc-900 dark:text-zinc-100 font-semibold'
              }`}
              title={destinationDisplay}
            >
              {destinationDisplay}
            </span>
          </div>
        </div>

        {/* Public link warning */}
        <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/25 p-2.5 rounded-md border border-amber-200 dark:border-amber-900/40 flex items-start gap-1.5 font-medium">
          <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
          <span>{t('modals.move.publicLinkWarning')}</span>
        </div>

        {/* Same-name destination warning */}
        {destinationConflicts.length > 0 && (
          <div className="text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50/70 dark:bg-amber-950/25 p-2.5 rounded-md border border-amber-200 dark:border-amber-900/40 flex items-start gap-1.5 font-medium">
            <AlertTriangle size={13} className="shrink-0 mt-0.5 text-amber-600 dark:text-amber-400" />
            <span>
              {t('modals.move.sameNameWarning', {
                names: destinationConflicts.map((c) => c.name).join(', '),
              })}
            </span>
          </div>
        )}

        {error && (
          <div className="text-[11px] text-red-655 bg-red-50/60 dark:bg-red-950/20 p-2.5 rounded-md border border-red-100 dark:border-red-900/30 flex items-start gap-1.5 font-medium">
            <AlertTriangle size={13} className="shrink-0 mt-0.5 text-red-655" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex justify-end gap-2 border-t border-zinc-100 dark:border-zinc-800/80 pt-4 mt-1">
          <button
            type="button"
            disabled={mutation.isPending}
            onClick={closeDialog}
            className="px-3 h-8.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white border border-zinc-200 dark:border-zinc-800 rounded-md hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer transition-colors disabled:opacity-50"
          >
            {t('modals.cancel')}
          </button>
          <button
            type="button"
            onClick={handleMove}
            disabled={!confirmEnabled}
            className="px-3.5 h-8.5 text-xs font-semibold text-white dark:text-zinc-900 bg-zinc-900 dark:bg-zinc-100 rounded-md hover:bg-zinc-800 dark:hover:bg-zinc-200 cursor-pointer shadow-sm transition-all flex items-center gap-1.5 disabled:opacity-50"
          >
            {mutation.isPending ? t('modals.move.moving') : t('modals.confirm')}
          </button>
        </div>
      </div>
    </Backdrop>
  );
}
