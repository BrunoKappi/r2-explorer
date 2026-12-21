import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import i18n from '../i18n/config';
import { fixMojibake, formatBytes } from './fileUtils';
import EmptyState from '../components/EmptyState';
import { FileExplorerHeader } from '../components/file-explorer/FileExplorerHeader';
import FileGridCard from '../components/FileGridCard';
import { useNavigationStore } from '../stores/navigationStore';
import { R2Item } from '../types';

test('fixMojibake decodes UTF-8-as-Latin1 accented names without corrupting valid UTF-8', () => {
  assert.equal(fixMojibake('relatÃ³rio.pdf'), 'relatório.pdf');
  assert.equal(fixMojibake('aÃ§Ã£o_Ã©_Ãºtil.txt'), 'ação_é_útil.txt');
  assert.equal(fixMojibake('relatório.pdf'), 'relatório.pdf');
  assert.equal(fixMojibake('ação.txt'), 'ação.txt');
  assert.equal(fixMojibake('plain-file.pdf'), 'plain-file.pdf');
});

test('formatBytes formats sizes above 1024 KB accurately without 1024 KB overflow or undefined TB', () => {
  assert.equal(formatBytes(0), '—');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(1024 * 500), '500 KB');
  assert.equal(formatBytes(1024 * 1024 - 1), '1 MB');
  assert.equal(formatBytes(1024 * 1024), '1 MB');
  assert.equal(formatBytes(1572864), '1.5 MB');
  assert.equal(formatBytes(1024 * 1024 * 1024), '1 GB');
  assert.equal(formatBytes(1024 * 1024 * 1024 * 1024), '1 TB');
});

test('EmptyState for search clarifies entire-bucket scope and includes clear search button', () => {
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <EmptyState isSearch={true} />
    </I18nextProvider>
  );

  assert.doesNotMatch(html, /neste diretório|in this directory/i);
  assert.match(html, /todo o bucket|entire bucket/i);
  assert.match(html, /Limpar busca|Clear search/i);
});

test('FileExplorerHeader renders recursive bucket search placeholder and clear button', () => {
  const queryClient = new QueryClient();
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <FileExplorerHeader
          localSearch="relatório"
          setLocalSearch={() => {}}
          handleSearchSubmit={() => {}}
          isLoading={false}
          onRefresh={() => {}}
        />
      </QueryClientProvider>
    </I18nextProvider>
  );

  assert.match(html, /todo o bucket \(recursivo\)|entire bucket \(recursive\)/i);
  assert.match(html, /title="(Limpar busca|Clear search)"/);
});

test('FileGridCard in mosaic mode fixes mojibake in accented names and formats >1024 KB sizes', () => {
  useNavigationStore.setState({ searchQuery: 'relatório' });
  const queryClient = new QueryClient();
  const item: R2Item = {
    id: '2026/relatÃ³rio.pdf',
    name: '2026/relatÃ³rio.pdf',
    type: 'file',
    path: '2026/relatÃ³rio.pdf',
    parentPath: '2026',
    size: 1572864, // 1.5 MB
    mimeType: 'application/pdf',
    createdAt: '2026-04-01T10:00:00.000Z',
    updatedAt: '2026-04-01T10:00:00.000Z',
  };

  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <FileGridCard
          item={item}
          viewMode="mosaic"
          allVisiblePaths={[item.path]}
        />
      </QueryClientProvider>
    </I18nextProvider>
  );

  assert.match(html, /title="2026\/relatório\.pdf"/);
  assert.match(html, />2026\/relatório\.pdf</);
  assert.match(html, /aria-label="Opções para 2026\/relatório\.pdf"/);
  assert.match(html, />1\.5 MB</);
});
