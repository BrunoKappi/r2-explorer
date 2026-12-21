/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState } from 'react';
import { AlertTriangle, FileText, Folder, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ConflictComparisonItem, ConflictResolution } from '../types';
import { formatBytes } from '../utils/fileUtils';
import { formatConflictDate } from '../utils/conflictUtils';
import Backdrop from './Backdrop';

interface ConflictResolutionModalProps {
  conflict: ConflictComparisonItem;
  currentIndex?: number;
  totalCount?: number;
  isSubmitting?: boolean;
  onResolve: (resolution: ConflictResolution, applyToAll: boolean) => void;
  onCancelAll: () => void;
}

export default function ConflictResolutionModal({
  conflict,
  currentIndex = 0,
  totalCount = 1,
  isSubmitting = false,
  onResolve,
  onCancelAll,
}: ConflictResolutionModalProps) {
  const { t } = useTranslation();
  const [applyToAll, setApplyToAll] = useState(false);

  const renderInfoCard = (
    label: string,
    info: { name: string; type: 'file' | 'folder'; size?: number; updatedAt: string },
    highlight: 'existing' | 'incoming'
  ) => {
    const borderClass =
      highlight === 'existing'
        ? 'border-amber-200/80 dark:border-amber-900/50 bg-amber-50/40 dark:bg-amber-950/15'
        : 'border-blue-200/80 dark:border-blue-900/50 bg-blue-50/40 dark:bg-blue-950/15';

    return (
      <div className={`rounded-lg border p-3 flex flex-col gap-1.5 ${borderClass}`}>
        <div className="text-[10px] font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          {label}
        </div>
        <div className="flex items-center gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100 break-all">
          {info.type === 'folder' ? (
            <Folder size={14} className="shrink-0 text-amber-500" />
          ) : (
            <FileText size={14} className="shrink-0 text-zinc-500 dark:text-zinc-400" />
          )}
          <span>{info.name}</span>
        </div>
        <div className="grid grid-cols-2 gap-2 text-[11px] text-zinc-600 dark:text-zinc-300 pt-1 border-t border-zinc-200/50 dark:border-zinc-800/70">
          <div>
            <span className="text-zinc-400 dark:text-zinc-500 block text-[10px]">
              {t('modals.conflict.size')}
            </span>
            <span className="font-mono">{formatBytes(info.size)}</span>
          </div>
          <div>
            <span className="text-zinc-400 dark:text-zinc-500 block text-[10px]">
              {t('modals.conflict.date')}
            </span>
            <span>{formatConflictDate(info.updatedAt)}</span>
          </div>
        </div>
      </div>
    );
  };

  return (
    <Backdrop onClose={onCancelAll}>
      <div className="flex items-center justify-between px-5 py-4 border-b border-zinc-100 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-900/40">
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-2">
          <AlertTriangle size={15} className="text-amber-500" />
          {t('modals.conflict.title')}
          {totalCount > 1 && (
            <span className="text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
              ({currentIndex + 1}/{totalCount})
            </span>
          )}
        </h3>
        <button
          type="button"
          disabled={isSubmitting}
          onClick={onCancelAll}
          className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-200 rounded p-1 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer transition-colors"
        >
          <X size={15} />
        </button>
      </div>

      <div className="p-5 flex flex-col gap-4 text-xs">
        <p className="text-zinc-600 dark:text-zinc-300 leading-relaxed">
          {t('modals.conflict.description', { name: conflict.existing.name })}
        </p>

        <div className="flex flex-col gap-2.5">
          {renderInfoCard(t('modals.conflict.existingLabel'), conflict.existing, 'existing')}
          {renderInfoCard(t('modals.conflict.newLabel'), conflict.incoming, 'incoming')}
        </div>

        {totalCount > 1 && currentIndex < totalCount - 1 && (
          <label className="flex items-center gap-2 text-[11px] text-zinc-600 dark:text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={applyToAll}
              onChange={(e) => setApplyToAll(e.target.checked)}
              className="rounded border-zinc-300 dark:border-zinc-700"
            />
            <span>{t('modals.conflict.applyToAll', { remaining: totalCount - currentIndex - 1 })}</span>
          </label>
        )}

        <div className="flex flex-wrap justify-end gap-2 border-t border-zinc-100 dark:border-zinc-800/80 pt-4 mt-1">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onResolve('cancel', applyToAll)}
            className="px-3 h-8.5 text-xs font-medium text-zinc-600 dark:text-zinc-300 hover:text-zinc-900 dark:hover:text-white border border-zinc-200 dark:border-zinc-800 rounded-md hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer transition-colors disabled:opacity-50"
          >
            {t('modals.conflict.cancel')}
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onResolve('keep_both', applyToAll)}
            className="px-3 h-8.5 text-xs font-semibold text-zinc-800 dark:text-zinc-100 bg-zinc-100 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 border border-zinc-200 dark:border-zinc-700 rounded-md cursor-pointer transition-colors disabled:opacity-50"
          >
            {t('modals.conflict.keepBoth')}
          </button>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={() => onResolve('overwrite', applyToAll)}
            className="px-3.5 h-8.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-md cursor-pointer shadow-sm transition-colors disabled:opacity-50"
          >
            {t('modals.conflict.overwrite')}
          </button>
        </div>
      </div>
    </Backdrop>
  );
}
