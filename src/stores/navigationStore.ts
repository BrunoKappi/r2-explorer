/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { create } from 'zustand';
import { UploadProgress, ConflictComparisonItem } from '../types';
import { ResolvedUploadEntry } from '../utils/conflictUtils';
import {
  normalizeFolderPath,
  parseNavigationFromSearch,
  pushNavigationUrl,
  replaceNavigationUrl,
} from '../utils/urlNavigation';

export interface PendingUploadBatch {
  readyToUpload: ResolvedUploadEntry[];
  conflicts: Array<{
    entry: ResolvedUploadEntry;
    comparison: ConflictComparisonItem;
  }>;
  currentIndex: number;
}

interface ContextMenuState {
  isOpen: boolean;
  x: number;
  y: number;
  targetPath: string | null;
  targetType: 'file' | 'folder' | 'empty';
}

interface NavigationState {
  currentPath: string; // Current folder path e.g. "" (root), "assets", "assets/imagens"
  selectedPaths: string[]; // List of paths currently selected
  lastSelectedPath: string | null; // Keeps track of the last clicked path for Shift range-selection
  searchQuery: string; // Global or local search string
  activeUploads: UploadProgress[]; // Current active mock uploads
  viewMode: 'details' | 'icons-sm' | 'icons-md' | 'icons-lg' | 'icons-xl' | 'mosaic'; // View preference
  buckets: { name: string; createdAt: string }[]; // Cloudflare R2 Buckets in account
  activeBucketName: string | null; // Currently explored bucket name

  // Context Menu State
  contextMenu: ContextMenuState;

  // Dialog State Management
  activeDialog: 'create_folder' | 'rename' | 'delete' | 'details' | 'move' | 'upload' | 'stats' | 'upload_conflict' | null;
  activeDialogTarget: string | null; // Primary target path (e.g. item to preview or rename)
  activeDialogTargets: string[]; // Multi-target paths (e.g. items to delete or move in bulk)
  pendingUploadBatch: PendingUploadBatch | null;
  setPendingUploadBatch: (batch: PendingUploadBatch | null) => void;

  // Navigation Actions
  setCurrentPath: (path: string) => void;
  syncNavigationFromUrl: (search: string) => void;
  setSearchQuery: (query: string) => void;
  setViewMode: (mode: 'details' | 'icons-sm' | 'icons-md' | 'icons-lg' | 'icons-xl' | 'mosaic') => void;
  setBuckets: (buckets: { name: string; createdAt: string }[]) => void;
  setActiveBucketName: (bucketName: string | null) => void;
  
  // Dialog Actions
  openDialog: (
    type: 'create_folder' | 'rename' | 'delete' | 'details' | 'move' | 'upload' | 'stats' | 'upload_conflict',
    target?: string | string[]
  ) => void;
  closeDialog: () => void;
  
  // Context Menu Actions
  openContextMenu: (x: number, y: number, targetPath: string | null, targetType: 'file' | 'folder' | 'empty') => void;
  closeContextMenu: () => void;

  // Selection Actions
  selectPath: (
    path: string,
    options: { ctrlKey: boolean; shiftKey: boolean; allVisiblePaths: string[] }
  ) => void;
  selectAll: (allVisiblePaths: string[]) => void;
  clearSelection: () => void;
  toggleSingleSelection: (path: string) => void;

  // Upload Actions
  addUpload: (upload: UploadProgress) => void;
  updateUploadProgress: (id: string, progress: number, status?: UploadProgress['status']) => void;
  clearUploads: () => void;
  skippedUploads: { skipped: number; total: number } | null;
  setSkippedUploads: (skipped: number, total: number) => void;
  clearSkippedUploads: () => void;

  // Clipboard Actions
  clipboardPaths: string[];
  copySelectionToClipboard: () => void;
  clearClipboard: () => void;

  // Prefixes view preference
  viewPrefixesAsFolders: boolean;
  setViewPrefixesAsFolders: (val: boolean) => void;

  // Sorting State
  sortColumn: 'name' | 'type' | 'size' | 'updatedAt';
  sortDirection: 'asc' | 'desc';
  setSort: (column: 'name' | 'type' | 'size' | 'updatedAt') => void;

  // Theme State
  theme: 'light' | 'dark';
  toggleTheme: () => void;

  // Global Toast State
  toast: { message: string; type: 'success' | 'error' } | null;
  showToast: (message: string, type?: 'success' | 'error') => void;
  clearToast: () => void;
}

const getStorageItem = (key: string): string | null => {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
};

const setStorageItem = (key: string, value: string): void => {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore storage errors
  }
};

const getSavedClipboard = (): string[] => {
  try {
    const saved = getStorageItem('r2_explorer_clipboard');
    return saved ? JSON.parse(saved) : [];
  } catch {
    return [];
  }
};

const initialUrlState =
  typeof window !== 'undefined'
    ? parseNavigationFromSearch(window.location.search)
    : { path: '', searchQuery: '' };

export const useNavigationStore = create<NavigationState>((set, get) => ({
  currentPath: initialUrlState.path,
  selectedPaths: [],
  lastSelectedPath: null,
  searchQuery: initialUrlState.searchQuery,
  activeUploads: [],
  viewMode: (getStorageItem('viewMode') as NavigationState['viewMode']) || 'details',
  buckets: [],
  activeBucketName: 'bkappi',
  clipboardPaths: getSavedClipboard(),
  viewPrefixesAsFolders: getStorageItem('viewPrefixesAsFolders') !== 'false',
  skippedUploads: null,
  sortColumn: 'name',
  sortDirection: 'asc',
  theme: (getStorageItem('theme') as 'light' | 'dark') || 'light',
  toast: null,

  // Context Menu Defaults
  contextMenu: {
    isOpen: false,
    x: 0,
    y: 0,
    targetPath: null,
    targetType: 'empty',
  },

  // Dialog Defaults
  activeDialog: null,
  activeDialogTarget: null,
  activeDialogTargets: [],
  pendingUploadBatch: null,
  setPendingUploadBatch: (batch) => set({ pendingUploadBatch: batch }),

  setCurrentPath: (path) => {
    const cleanPath = normalizeFolderPath(path);
    pushNavigationUrl(cleanPath, '');
    set({
      currentPath: cleanPath,
      selectedPaths: [], // Clear selection when navigating
      lastSelectedPath: null,
      searchQuery: '', // Clear query on directory shift
    });
  },

  syncNavigationFromUrl: (search) => {
    const { path, searchQuery } = parseNavigationFromSearch(search);
    set({
      currentPath: path,
      searchQuery,
      selectedPaths: [],
      lastSelectedPath: null,
    });
  },

  setSearchQuery: (query) => {
    replaceNavigationUrl(get().currentPath, query);
    set({ searchQuery: query });
  },

  setViewMode: (mode) => {
    setStorageItem('viewMode', mode);
    set({ viewMode: mode });
  },

  setBuckets: (buckets) => set({ buckets }),

  setActiveBucketName: (bucketName) => {
    const prevBucket = get().activeBucketName;
    if (prevBucket !== bucketName) {
      pushNavigationUrl('', '');
    }
    set({
      activeBucketName: bucketName,
      currentPath: prevBucket !== bucketName ? '' : get().currentPath,
      selectedPaths: [],
      lastSelectedPath: null,
    });
  },

  openDialog: (type, target) =>
    set(() => {
      let activeDialogTarget: string | null = null;
      let activeDialogTargets: string[] = [];

      if (target) {
        if (Array.isArray(target)) {
          activeDialogTargets = target;
          activeDialogTarget = target[0] || null;
        } else {
          activeDialogTarget = target;
          activeDialogTargets = [target];
        }
      }

      return {
        activeDialog: type,
        activeDialogTarget,
        activeDialogTargets,
      };
    }),

  closeDialog: () =>
    set({
      activeDialog: null,
      activeDialogTarget: null,
      activeDialogTargets: [],
    }),

  openContextMenu: (x, y, targetPath, targetType) =>
    set({
      contextMenu: {
        isOpen: true,
        x,
        y,
        targetPath,
        targetType,
      },
    }),

  closeContextMenu: () =>
    set((state) => ({
      contextMenu: {
        ...state.contextMenu,
        isOpen: false,
      },
    })),

  selectPath: (path, { ctrlKey, shiftKey, allVisiblePaths }) =>
    set((state) => {
      let nextSelection = [...state.selectedPaths];
      let nextLastSelected = path;

      if (shiftKey && state.lastSelectedPath && allVisiblePaths.includes(state.lastSelectedPath)) {
        const startIndex = allVisiblePaths.indexOf(state.lastSelectedPath);
        const endIndex = allVisiblePaths.indexOf(path);
        const [low, high] = startIndex < endIndex ? [startIndex, endIndex] : [endIndex, startIndex];
        
        const range = allVisiblePaths.slice(low, high + 1);
        
        if (ctrlKey) {
          const uniqueNew = range.filter((p) => !nextSelection.includes(p));
          nextSelection = [...nextSelection, ...uniqueNew];
        } else {
          nextSelection = range;
        }
        nextLastSelected = state.lastSelectedPath;
      } else if (ctrlKey) {
        if (nextSelection.includes(path)) {
          nextSelection = nextSelection.filter((p) => p !== path);
        } else {
          nextSelection.push(path);
        }
      } else {
        nextSelection = [path];
      }

      return {
        selectedPaths: nextSelection,
        lastSelectedPath: nextLastSelected,
      };
    }),

  selectAll: (allVisiblePaths) =>
    set({
      selectedPaths: allVisiblePaths,
      lastSelectedPath: allVisiblePaths[0] || null,
    }),

  clearSelection: () =>
    set({
      selectedPaths: [],
      lastSelectedPath: null,
    }),

  toggleSingleSelection: (path) =>
    set((state) => {
      const isSelected = state.selectedPaths.includes(path);
      return {
        selectedPaths: isSelected ? [] : [path],
        lastSelectedPath: isSelected ? null : path,
      };
    }),

  addUpload: (upload) =>
    set((state) => ({
      activeUploads: [upload, ...state.activeUploads],
    })),

  updateUploadProgress: (id, progress, status) =>
    set((state) => ({
      activeUploads: state.activeUploads.map((up) =>
        up.id === id ? { ...up, progress, ...(status ? { status } : {}) } : up
      ),
    })),

  clearUploads: () =>
    set({
      activeUploads: [],
    }),

  setSkippedUploads: (skipped, total) =>
    set({
      skippedUploads: { skipped, total },
    }),

  clearSkippedUploads: () =>
    set({
      skippedUploads: null,
    }),

  copySelectionToClipboard: () =>
    set((state) => {
      const paths = [...state.selectedPaths];
      try {
        localStorage.setItem('r2_explorer_clipboard', JSON.stringify(paths));
      } catch (err) {
        console.error('Failed to save clipboard to localStorage', err);
      }
      return { clipboardPaths: paths };
    }),

  clearClipboard: () =>
    set(() => {
      try {
        localStorage.removeItem('r2_explorer_clipboard');
      } catch (err) {
        console.error('Failed to clear clipboard in localStorage', err);
      }
      return { clipboardPaths: [] };
    }),

  setViewPrefixesAsFolders: (val: boolean) => {
    setStorageItem('viewPrefixesAsFolders', String(val));
    set({ viewPrefixesAsFolders: val });
  },

  setSort: (column) =>
    set((state) => {
      const isSameColumn = state.sortColumn === column;
      const nextDirection = isSameColumn
        ? state.sortDirection === 'asc'
          ? 'desc'
          : 'asc'
        : 'asc';
      return {
        sortColumn: column,
        sortDirection: nextDirection,
      };
    }),

  toggleTheme: () =>
    set((state) => {
      const nextTheme = state.theme === 'light' ? 'dark' : 'light';
      setStorageItem('theme', nextTheme);
      const root = window.document.documentElement;
      if (nextTheme === 'dark') {
        root.classList.add('dark');
      } else {
        root.classList.remove('dark');
      }
      return { theme: nextTheme };
    }),

  showToast: (message, type = 'success') => {
    set({ toast: { message, type } });
    if (typeof window !== 'undefined') {
      window.setTimeout(() => {
        set((state) =>
          state.toast?.message === message ? { toast: null } : state
        );
      }, 3500);
    }
  },

  clearToast: () => set({ toast: null }),
}));

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === 'r2_explorer_clipboard') {
      try {
        const paths = e.newValue ? JSON.parse(e.newValue) : [];
        useNavigationStore.setState({ clipboardPaths: paths });
      } catch (err) {
        console.error('Failed to parse clipboard from storage event', err);
      }
    }
  });

  window.addEventListener('popstate', () => {
    useNavigationStore.getState().syncNavigationFromUrl(window.location.search);
  });
}

