/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { QueryClient } from '@tanstack/react-query';

export const BUCKET_QUERY_KEYS = [
  ['objects'],
  ['folders-tree'],
  ['folders-count'],
  ['all-objects-recursive'],
  ['all-files-recursive'],
] as const;

export function invalidateBucketQueries(queryClient: QueryClient): void {
  for (const queryKey of BUCKET_QUERY_KEYS) {
    queryClient.invalidateQueries({ queryKey: [...queryKey] });
  }
}
