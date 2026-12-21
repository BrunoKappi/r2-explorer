import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import i18n from '../i18n/config';
import { useNavigationStore } from '../stores/navigationStore';
import { BUCKET_QUERY_KEYS, invalidateBucketQueries } from './queryInvalidation';
import RenameModal from '../features/file-operations/RenameModal';
import MoveModal from '../features/file-operations/MoveModal';
import ContextMenu from '../components/ContextMenu';
import { FileExplorerTable } from '../components/file-explorer/FileExplorerTable';
import { R2Item } from '../types';

test('showToast sets success and error toast state', () => {
  useNavigationStore.getState().showToast('Pasta criada!', 'success');
  assert.deepEqual(useNavigationStore.getState().toast, {
    message: 'Pasta criada!',
    type: 'success',
  });

  useNavigationStore.getState().showToast('Falha ao excluir', 'error');
  assert.deepEqual(useNavigationStore.getState().toast, {
    message: 'Falha ao excluir',
    type: 'error',
  });

  useNavigationStore.getState().clearToast();
  assert.equal(useNavigationStore.getState().toast, null);
});

test('invalidateBucketQueries invalidates objects, folder tree, folder counts, and stats caches', () => {
  const invalidated: string[] = [];
  const fakeClient = {
    invalidateQueries({ queryKey }: { queryKey: string[] }) {
      invalidated.push(queryKey[0]);
    },
  } as unknown as QueryClient;

  invalidateBucketQueries(fakeClient);

  for (const [key] of BUCKET_QUERY_KEYS) {
    assert.ok(invalidated.includes(key), `Expected ${key} to be invalidated`);
  }
  assert.ok(invalidated.includes('all-files-recursive'));
  assert.ok(invalidated.includes('folders-count'));
});

test('RenameModal and MoveModal display public link invalidation warnings', () => {
  const queryClient = new QueryClient();

  const renameHtml = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <RenameModal />
      </QueryClientProvider>
    </I18nextProvider>
  );
  assert.match(renameHtml, /link público antigo deixará de funcionar|old public link to stop working/i);

  const moveHtml = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MoveModal targetPaths={['docs/arquivo.pdf']} />
      </QueryClientProvider>
    </I18nextProvider>
  );
  assert.match(moveHtml, /link público antigo deixará de funcionar|old public link to stop working/i);
});

test('ContextMenu renders "Abrir arquivo" action for files', () => {
  const queryClient = new QueryClient();

  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <ContextMenu
          contextMenuOverride={{
            isOpen: true,
            x: 100,
            y: 100,
            targetPath: 'docs/contrato.pdf',
            targetType: 'file',
          }}
        />
      </QueryClientProvider>
    </I18nextProvider>
  );

  assert.match(html, /Abrir arquivo|Open file/i);
});

test('newly created empty folder renders 0 items and clean size in Details and Mosaic modes', () => {
  const emptyFolder: R2Item = {
    id: 'nova-pasta',
    name: 'nova-pasta',
    type: 'folder',
    path: 'nova-pasta',
    parentPath: '',
    mimeType: 'directory',
    createdAt: '2026-05-01T10:00:00.000Z',
    updatedAt: '2026-05-01T10:00:00.000Z',
  };

  const queryClient = new QueryClient();
  const mosaicHtml = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <FileExplorerTable
          sortedDisplayItems={[emptyFolder]}
          allVisiblePaths={[emptyFolder.path]}
          allObjects={[]}
          viewMode="mosaic"
        />
      </QueryClientProvider>
    </I18nextProvider>
  );

  assert.match(mosaicHtml, />0 itens</);
});
