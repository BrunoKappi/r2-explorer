/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export function isSelfOrDescendantTarget(
  targetFolderPath: string,
  sourcePaths: string[]
): boolean {
  const cleanTarget = targetFolderPath.replace(/^\/+|\/+$/g, '');
  if (!cleanTarget) return false;

  return sourcePaths.some((sourcePath) => {
    const cleanSource = sourcePath.replace(/^\/+|\/+$/g, '');
    return (
      cleanTarget === cleanSource || cleanTarget.startsWith(`${cleanSource}/`)
    );
  });
}

export function getMoveDestinationPaths(
  sourcePaths: string[],
  targetFolderPath: string
): string[] {
  const cleanTarget = targetFolderPath.replace(/^\/+|\/+$/g, '');
  const results: string[] = [];

  for (const sourcePath of sourcePaths) {
    const cleanSource = sourcePath.replace(/^\/+|\/+$/g, '');
    if (!cleanSource) continue;
    const itemName = cleanSource.split('/').pop() || cleanSource;
    const destPath = cleanTarget ? `${cleanTarget}/${itemName}` : itemName;
    if (destPath !== cleanSource) {
      results.push(destPath);
    }
  }

  return results;
}

export function canConfirmMove(
  selectedFolderId: string | null,
  sourcePaths: string[],
  isLoading: boolean,
  isPending: boolean
): boolean {
  if (selectedFolderId === null || isLoading || isPending || sourcePaths.length === 0) {
    return false;
  }
  if (isSelfOrDescendantTarget(selectedFolderId, sourcePaths)) {
    return false;
  }
  return true;
}

export function formatMoveOriginSummary(sourcePaths: string[]): string {
  if (sourcePaths.length === 0) return '—';
  if (sourcePaths.length === 1) return sourcePaths[0];
  return `${sourcePaths[0]} (+${sourcePaths.length - 1})`;
}
