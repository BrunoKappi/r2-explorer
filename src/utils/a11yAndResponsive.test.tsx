import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import i18n from '../i18n/config';
import { FileExplorerTable } from '../components/file-explorer/FileExplorerTable';
import { FileExplorerHeader } from '../components/file-explorer/FileExplorerHeader';
import Backdrop from '../components/Backdrop';
import { getReadableType } from './fileUtils';
import { R2Item } from '../types';

const sampleItems: R2Item[] = [
  {
    id: 'documentos',
    name: 'documentos',
    type: 'folder',
    path: 'documentos',
    parentPath: '',
    mimeType: 'directory',
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
  },
  {
    id: 'contrato.pdf',
    name: 'contrato.pdf',
    type: 'file',
    path: 'contrato.pdf',
    parentPath: '',
    size: 4096,
    mimeType: 'application/pdf',
    createdAt: '2026-04-01T12:00:00.000Z',
    updatedAt: '2026-04-01T12:00:00.000Z',
  },
];

test('table checkboxes, folder names, and sortable headers are semantic keyboard-operable elements in PT-BR', () => {
  const queryClient = new QueryClient();
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <FileExplorerTable
          sortedDisplayItems={sampleItems}
          allVisiblePaths={sampleItems.map((i) => i.path)}
          allObjects={sampleItems}
          viewMode="details"
        />
      </QueryClientProvider>
    </I18nextProvider>
  );

  // Semantic select-all & row checkboxes
  assert.match(html, /<button type="button" role="checkbox" aria-checked="false" aria-label="Selecionar todos os itens"/);
  assert.match(html, /<button type="button" role="checkbox" aria-checked="false" aria-label="Selecionar documentos"/);
  assert.match(html, /<button type="button" role="checkbox" aria-checked="false" aria-label="Selecionar contrato\.pdf"/);

  // Sortable headers with aria-sort and semantic button
  assert.match(html, /<th aria-sort="ascending"/);
  assert.match(html, /<button type="button" aria-label="Ordenar por /);

  // Folder name is a semantic keyboard-clickable button
  assert.match(html, /<button type="button" title="documentos\/" aria-label="Abrir pasta documentos"/);

  // Table scrolls only inside its own container
  assert.match(html, /class="w-full max-w-full overflow-x-auto relative select-none"/);
});

test('header toolbar wraps cleanly on narrow viewports while preserving desktop layout and ARIA menus', () => {
  const queryClient = new QueryClient();
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <FileExplorerHeader
          localSearch=""
          setLocalSearch={() => {}}
          handleSearchSubmit={() => {}}
          isLoading={false}
          onRefresh={() => {}}
        />
      </QueryClientProvider>
    </I18nextProvider>
  );

  // Narrow-viewport wrapping classes
  assert.match(html, /flex-col sm:flex-row/);
  assert.match(html, /flex-wrap sm:flex-nowrap/);

  // Semantic checkbox and ARIA menu triggers
  assert.match(html, /<button type="button" role="checkbox"/);
  assert.match(html, /aria-haspopup="menu" aria-expanded="false"/);
});

test('Backdrop renders accessible modal dialog attributes', () => {
  const html = renderToStaticMarkup(
    <Backdrop onClose={() => {}}>
      <div>Conteúdo</div>
    </Backdrop>
  );

  assert.match(html, /role="dialog"/);
  assert.match(html, /aria-modal="true"/);
});

test('getReadableType returns PT-BR label for generic files', () => {
  assert.equal(getReadableType('application/octet-stream', 'backup.bin'), 'Arquivo BIN');
});
