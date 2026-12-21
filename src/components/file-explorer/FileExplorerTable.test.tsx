import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n/config';
import { useNavigationStore } from '../../stores/navigationStore';
import { FileExplorerTable } from './FileExplorerTable';
import { R2Item } from '../../types';

const sampleItems: R2Item[] = [
  {
    id: 'projetos-2026',
    name: 'projetos-2026',
    type: 'folder',
    path: 'projetos-2026',
    parentPath: '',
    mimeType: 'directory',
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
  },
  {
    id: 'relatorio-anual-muito-longo.pdf',
    name: 'relatorio-anual-muito-longo.pdf',
    type: 'file',
    path: 'relatorio-anual-muito-longo.pdf',
    parentPath: '',
    size: 2048,
    mimeType: 'application/pdf',
    createdAt: '2026-04-02T12:30:00.000Z',
    updatedAt: '2026-04-02T12:30:00.000Z',
  },
];

const sampleAllObjects: R2Item[] = [
  ...sampleItems,
  {
    id: 'projetos-2026/a.txt',
    name: 'a.txt',
    type: 'file',
    path: 'projetos-2026/a.txt',
    parentPath: 'projetos-2026',
    size: 512,
    mimeType: 'text/plain',
    createdAt: '2026-04-01T10:05:00.000Z',
    updatedAt: '2026-04-01T10:05:00.000Z',
  },
  {
    id: 'projetos-2026/b.txt',
    name: 'b.txt',
    type: 'file',
    path: 'projetos-2026/b.txt',
    parentPath: 'projetos-2026',
    size: 1024,
    mimeType: 'text/plain',
    createdAt: '2026-04-01T10:10:00.000Z',
    updatedAt: '2026-04-01T10:10:00.000Z',
  },
];

function renderExplorer(viewMode: 'mosaic' | 'details'): string {
  useNavigationStore.setState({ viewMode, selectedPaths: [] });
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <FileExplorerTable
          sortedDisplayItems={sampleItems}
          allVisiblePaths={sampleItems.map((i) => i.path)}
          allObjects={sampleAllObjects}
          viewMode={viewMode}
        />
      </QueryClientProvider>
    </I18nextProvider>
  );
}

test('mosaic mode renders folders and files with full name title, type, size/items, options menu, and keyboard-clickable folder', () => {
  const html = renderExplorer('mosaic');

  // Distinguishable folder and file cards, keyboard focusable
  assert.match(html, /data-item-type="folder"/);
  assert.match(html, /data-item-type="file"/);
  assert.match(html, /tabindex="0"/i);

  // Full name with truncation and title attribute
  assert.match(html, /title="projetos-2026\/"/);
  assert.match(html, /title="relatorio-anual-muito-longo\.pdf"/);
  assert.match(html, /class="[^"]*truncate[^"]*"/);

  // Folder is a keyboard-clickable <button type="button">
  assert.match(html, /<button type="button" title="projetos-2026\/"[^>]*>projetos-2026\/<\/button>/);

  // Type and size/items metadata
  assert.match(html, />Pasta</);
  assert.match(html, />2 itens</);
  assert.match(html, />PDF</);
  assert.match(html, />2 KB</);

  // Options menu button equivalent to Details list
  assert.match(html, /title="Opções" aria-label="Opções para projetos-2026"/);
  assert.match(html, /title="Opções" aria-label="Opções para relatorio-anual-muito-longo\.pdf"/);
});

test('details mode continues rendering table rows for folders and files without regression', () => {
  const html = renderExplorer('details');

  assert.match(html, /<table/);
  assert.match(html, /<thead/);
  assert.match(html, /<tbody/);
  assert.match(html, /data-path="projetos-2026"/);
  assert.match(html, /data-path="relatorio-anual-muito-longo\.pdf"/);
  assert.match(html, />Pasta</);
  assert.match(html, />PDF</);
  assert.match(html, />2 KB</);
  assert.match(html, /title="Opções"/);
});
