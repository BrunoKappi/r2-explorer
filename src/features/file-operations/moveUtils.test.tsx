import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n/config';
import { useNavigationStore } from '../../stores/navigationStore';
import MoveModal from './MoveModal';
import {
  canConfirmMove,
  getMoveDestinationPaths,
  isSelfOrDescendantTarget,
} from './moveUtils';

test('isSelfOrDescendantTarget blocks moving folder into itself or descendants', () => {
  assert.equal(isSelfOrDescendantTarget('docs', ['docs']), true);
  assert.equal(isSelfOrDescendantTarget('docs/sub', ['docs']), true);
  assert.equal(isSelfOrDescendantTarget('outro', ['docs']), false);
  assert.equal(isSelfOrDescendantTarget('', ['docs']), false);
});

test('canConfirmMove requires explicit destination and blocks self-move', () => {
  assert.equal(canConfirmMove(null, ['docs/a.txt'], false, false), false);
  assert.equal(canConfirmMove('', ['docs/a.txt'], false, false), true);
  assert.equal(canConfirmMove('destino', ['docs/a.txt'], false, false), true);
  assert.equal(canConfirmMove('docs', ['docs'], false, false), false);
  assert.equal(canConfirmMove('docs/sub', ['docs'], false, false), false);
});

test('getMoveDestinationPaths computes target paths for conflict checking', () => {
  assert.deepEqual(
    getMoveDestinationPaths(['origem/a.txt', 'origem/b.pdf'], 'destino'),
    ['destino/a.txt', 'destino/b.pdf']
  );
  assert.deepEqual(
    getMoveDestinationPaths(['origem/a.txt'], ''),
    ['a.txt']
  );
});

test('MoveModal renders without pre-selected root, shows origin and destination, and disables confirm initially', () => {
  useNavigationStore.setState({
    activeDialog: 'move',
    activeDialogTargets: ['docs/relatorio.pdf'],
    activeBucketName: 'bkappi',
    currentPath: 'docs',
  });

  const queryClient = new QueryClient();
  const html = renderToStaticMarkup(
    <I18nextProvider i18n={i18n}>
      <QueryClientProvider client={queryClient}>
        <MoveModal targetPaths={['docs/relatorio.pdf']} />
      </QueryClientProvider>
    </I18nextProvider>
  );

  // Origin and destination summary visible
  assert.match(html, /docs\/relatorio\.pdf/);
  assert.match(html, /Origem:|Origin:/);
  assert.match(html, /Destino:|Destination:/);

  // Confirm button is disabled when no destination is selected
  assert.match(html, /<button type="button" disabled=""[^>]*>(Confirmar|Confirm)<\/button>/);
});
