/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

export interface UploadItem {
  file: File;
  relativePath: string;
}

/**
 * Traverses a FileSystemEntry (HTML5 Drag and Drop Directory) recursively to find all files.
 */
export async function traverseDirectoryEntry(
  entry: FileSystemEntry,
  relativePath: string = ''
): Promise<UploadItem[]> {
  const results: UploadItem[] = [];
  if (entry.isFile) {
    const fileEntry = entry as FileSystemFileEntry;
    const file = await new Promise<File>((resolve, reject) => {
      fileEntry.file(resolve, reject);
    });
    results.push({ file, relativePath: relativePath + file.name });
  } else if (entry.isDirectory) {
    const dirEntry = entry as FileSystemDirectoryEntry;
    const dirReader = dirEntry.createReader();
    const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => {
      dirReader.readEntries(resolve, reject);
    });
    for (const nestedEntry of entries) {
      const nestedFiles = await traverseDirectoryEntry(nestedEntry, relativePath + entry.name + '/');
      results.push(...nestedFiles);
    }
  }
  return results;
}

/**
 * Fixes UTF-8 strings that were mistakenly decoded as Latin-1 (mojibake),
 * e.g. "relatÃ³rio.pdf" -> "relatório.pdf". Leaves valid strings untouched.
 */
export function fixMojibake(value: string): string {
  if (!value) return value;
  // Only attempt if there are extended Latin-1 bytes (0x80-0xFF) and no higher code points
  let hasExtendedLatin1 = false;
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code > 0xff) return value;
    if (code >= 0x80) hasExtendedLatin1 = true;
  }
  if (!hasExtendedLatin1) return value;

  try {
    const bytes = Uint8Array.from(value, (ch) => ch.charCodeAt(0));
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return decoded || value;
  } catch {
    return value;
  }
}

/**
 * Format bytes to readable size
 */
export function formatBytes(bytes?: number): string {
  if (bytes === undefined || bytes === null || bytes <= 0 || Number.isNaN(bytes)) return '—';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1);
  let value = bytes / Math.pow(k, i);
  if (i < sizes.length - 1 && Number(value.toFixed(1)) >= k) {
    i += 1;
    value = bytes / Math.pow(k, i);
  }
  return parseFloat(value.toFixed(1)) + ' ' + sizes[i];
}

/**
 * Get human readable file details from MIME type and filename
 */
export function getReadableType(mime: string, name: string): string {
  if (mime === 'directory') return 'Pasta';
  const ext = name.split('.').pop()?.toUpperCase() || 'ARQUIVO';
  if (mime.includes('pdf')) return 'PDF';
  if (mime.startsWith('image/')) return `Imagem ${ext}`;
  if (mime.includes('json')) return 'Configuração JSON';
  if (mime.includes('javascript') || mime.includes('typescript') || name.endsWith('.tsx') || name.endsWith('.ts')) return 'Código-fonte';
  return `Arquivo ${ext}`;
}

/**
 * Resolves the functional public URL for an object (mimicking the backend pattern)
 */
export function getShareUrl(bucketName: string | null, path: string): string {
  const activeBucket = bucketName || 'bkappi';
  if (activeBucket === 'bkappi' || activeBucket === 'cdn.bkappi.com') {
    return `https://cdn.bkappi.com/${path}`;
  }
  // Otherwise, fallback to download proxy URL from current window origin
  const origin = window.location.origin;
  return `${origin}/api/r2/download?bucket=${encodeURIComponent(activeBucket)}&key=${encodeURIComponent(path)}`;
}
