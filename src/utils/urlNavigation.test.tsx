import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildNavigationUrl,
  normalizeFolderPath,
  parseNavigationFromSearch,
} from './urlNavigation';
import { useNavigationStore } from '../stores/navigationStore';
import Breadcrumbs from '../features/bucket-navigation/Breadcrumbs';

function createMockBrowserWindow(initialSearch = '') {
  const listeners = new Map<string, Array<() => void>>();
  const historyStack: Array<{ url: string; search: string }> = [
    {
      url: initialSearch ? `/${initialSearch}` : '/',
      search: initialSearch,
    },
  ];
  let historyIndex = 0;

  const win = {
    location: {
      pathname: '/',
      search: initialSearch,
    },
    history: {
      pushState(_state: unknown, _title: string, nextUrl: string) {
        const [, q = ''] = nextUrl.split('?');
        const nextSearch = q ? `?${q}` : '';
        historyStack.splice(historyIndex + 1);
        historyStack.push({ url: nextUrl, search: nextSearch });
        historyIndex = historyStack.length - 1;
        win.location.search = nextSearch;
      },
      replaceState(_state: unknown, _title: string, nextUrl: string) {
        const [, q = ''] = nextUrl.split('?');
        const nextSearch = q ? `?${q}` : '';
        historyStack[historyIndex] = { url: nextUrl, search: nextSearch };
        win.location.search = nextSearch;
      },
      back() {
        if (historyIndex > 0) {
          historyIndex--;
          win.location.search = historyStack[historyIndex].search;
          for (const cb of listeners.get('popstate') || []) cb();
        }
      },
      forward() {
        if (historyIndex < historyStack.length - 1) {
          historyIndex++;
          win.location.search = historyStack[historyIndex].search;
          for (const cb of listeners.get('popstate') || []) cb();
        }
      },
    },
    addEventListener(event: string, cb: () => void) {
      const list = listeners.get(event) || [];
      list.push(cb);
      listeners.set(event, list);
    },
    _historyStack: historyStack,
  };

  return win;
}

test('normalizeFolderPath and parseNavigationFromSearch support deep links and search params', () => {
  assert.equal(normalizeFolderPath('/assets/imagens/'), 'assets/imagens');
  assert.equal(normalizeFolderPath('assets\\imagens\\'), 'assets/imagens');

  assert.deepEqual(parseNavigationFromSearch('?prefix=assets%2Fimagens&q=logo'), {
    path: 'assets/imagens',
    searchQuery: 'logo',
  });

  assert.deepEqual(parseNavigationFromSearch(''), {
    path: '',
    searchQuery: '',
  });
});

test('buildNavigationUrl produces per-folder URLs and preserves search query', () => {
  assert.equal(buildNavigationUrl('/', ''), '/');
  assert.equal(buildNavigationUrl('/', 'docs/2026'), '/?prefix=docs%2F2026');
  assert.equal(
    buildNavigationUrl('/', 'docs/2026', 'nota'),
    '/?prefix=docs%2F2026&q=nota'
  );
  assert.equal(buildNavigationUrl('/', '', 'nota'), '/?q=nota');
});

test('browser Back/Forward and reload preserve folder navigation and search without leaving the app', () => {
  const prevWindow = (globalThis as any).window;
  const mockWin = createMockBrowserWindow('?prefix=projetos%2F2026');
  (globalThis as any).window = mockWin;

  try {
    // Simulate reload / deep-link sync
    useNavigationStore.getState().syncNavigationFromUrl(mockWin.location.search);
    assert.equal(useNavigationStore.getState().currentPath, 'projetos/2026');

    // Breadcrumb reflects restored deep-linked folder
    const breadcrumbHtml = renderToStaticMarkup(
      <Breadcrumbs currentPath={useNavigationStore.getState().currentPath} />
    );
    assert.match(breadcrumbHtml, />projetos</);
    assert.match(breadcrumbHtml, />2026</);

    // Navigate into subfolder (pushes history entry)
    useNavigationStore.getState().setCurrentPath('projetos/2026/contratos');
    assert.equal(mockWin.location.search, '?prefix=projetos%2F2026%2Fcontratos');
    assert.equal(useNavigationStore.getState().currentPath, 'projetos/2026/contratos');

    // Set search query (replaces URL without breaking folder prefix)
    useNavigationStore.getState().setSearchQuery('assinado');
    assert.equal(mockWin.location.search, '?prefix=projetos%2F2026%2Fcontratos&q=assinado');
    assert.equal(useNavigationStore.getState().searchQuery, 'assinado');

    // Browser Back navigates to previous folder
    mockWin.history.back();
    useNavigationStore.getState().syncNavigationFromUrl(mockWin.location.search);
    assert.equal(useNavigationStore.getState().currentPath, 'projetos/2026');
    assert.equal(useNavigationStore.getState().searchQuery, '');

    // Browser Forward returns to subfolder with preserved search
    mockWin.history.forward();
    useNavigationStore.getState().syncNavigationFromUrl(mockWin.location.search);
    assert.equal(useNavigationStore.getState().currentPath, 'projetos/2026/contratos');
    assert.equal(useNavigationStore.getState().searchQuery, 'assinado');
  } finally {
    (globalThis as any).window = prevWindow;
  }
});
