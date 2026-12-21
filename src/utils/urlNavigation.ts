/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface UrlNavigationState {
  path: string;
  searchQuery: string;
}

export function normalizeFolderPath(rawPath: string | null | undefined): string {
  if (!rawPath) return '';
  return rawPath
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\/+|\/+$/g, '');
}

export function parseNavigationFromSearch(search: string): UrlNavigationState {
  const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
  const rawPrefix = params.get('prefix');
  const rawQuery = params.get('q') ?? params.get('search') ?? '';

  return {
    path: normalizeFolderPath(rawPrefix),
    searchQuery: rawQuery,
  };
}

export function buildNavigationUrl(
  pathname: string,
  path: string,
  searchQuery: string = ''
): string {
  const cleanPath = normalizeFolderPath(path);
  const params = new URLSearchParams();

  if (cleanPath) {
    params.set('prefix', cleanPath);
  }
  if (searchQuery) {
    params.set('q', searchQuery);
  }

  const queryString = params.toString();
  const basePath = pathname || '/';
  return queryString ? `${basePath}?${queryString}` : basePath;
}

export function pushNavigationUrl(path: string, searchQuery: string = ''): void {
  if (typeof window === 'undefined' || !window.history?.pushState) return;
  const nextUrl = buildNavigationUrl(window.location.pathname, path, searchQuery);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (nextUrl !== currentUrl) {
    window.history.pushState({ path: normalizeFolderPath(path), searchQuery }, '', nextUrl);
  }
}

export function replaceNavigationUrl(path: string, searchQuery: string = ''): void {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  const nextUrl = buildNavigationUrl(window.location.pathname, path, searchQuery);
  const currentUrl = `${window.location.pathname}${window.location.search}`;
  if (nextUrl !== currentUrl) {
    window.history.replaceState({ path: normalizeFolderPath(path), searchQuery }, '', nextUrl);
  }
}
