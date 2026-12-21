import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getUploadTargetPaths,
  partitionUploadConflicts,
} from './conflictUtils.ts';

test('getUploadTargetPaths resolves root and nested folder paths', () => {
  assert.deepEqual(getUploadTargetPaths('notas.pdf', ''), {
    targetParentPath: '',
    targetPath: 'notas.pdf',
    fileName: 'notas.pdf',
  });

  assert.deepEqual(getUploadTargetPaths('sub/notas.pdf', 'docs'), {
    targetParentPath: 'docs/sub',
    targetPath: 'docs/sub/notas.pdf',
    fileName: 'notas.pdf',
  });
});

test('partitionUploadConflicts separates conflicting and non-conflicting files with metadata', () => {
  const existingFile = new File(['new-content'], 'existente.txt', {
    type: 'text/plain',
    lastModified: new Date('2026-05-01T14:00:00.000Z').getTime(),
  });
  const freshFile = new File(['ok'], 'novo.txt', {
    type: 'text/plain',
    lastModified: new Date('2026-05-01T14:05:00.000Z').getTime(),
  });

  const { readyToUpload, conflicts } = partitionUploadConflicts(
    [
      { file: existingFile, relativePath: 'existente.txt' },
      { file: freshFile, relativePath: 'novo.txt' },
    ],
    'pasta',
    [
      {
        path: 'pasta/existente.txt',
        name: 'existente.txt',
        type: 'file',
        size: 42,
        updatedAt: '2026-04-01T10:00:00.000Z',
      },
    ]
  );

  assert.equal(readyToUpload.length, 1);
  assert.equal(readyToUpload[0].targetPath, 'pasta/novo.txt');

  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].comparison.existing.name, 'existente.txt');
  assert.equal(conflicts[0].comparison.existing.size, 42);
  assert.equal(conflicts[0].comparison.existing.updatedAt, '2026-04-01T10:00:00.000Z');
  assert.equal(conflicts[0].comparison.incoming.name, 'existente.txt');
  assert.equal(conflicts[0].comparison.incoming.size, existingFile.size);
  assert.equal(conflicts[0].comparison.incoming.updatedAt, '2026-05-01T14:00:00.000Z');
});
