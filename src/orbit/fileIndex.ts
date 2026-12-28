import type { OrbitFileIndex, OrbitIndexedChunk, OrbitIndexedFileMeta } from './types';

export const FILE_INDEX_STORAGE_KEY = 'orbit_file_index_v1';
export const MAX_INDEXED_FILE_BYTES = 256 * 1024; // 256 KB per file
export const MAX_TOTAL_INDEX_BYTES = 1.5 * 1024 * 1024; // 1.5 MB total text cap for localStorage safety
export const INDEX_CHUNK_CHARS = 1000;

const IGNORED_PATH_SEGMENTS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.vite',
  '.capacitor',
  '.gradle',
  'coverage',
  '__pycache__',
  '.playwright-cli',
  '.aistudio',
]);

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.svg',
  '.mp3',
  '.wav',
  '.ogg',
  '.mp4',
  '.webm',
  '.zip',
  '.tar',
  '.gz',
  '.7z',
  '.rar',
  '.pdf',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.apk',
  '.aab',
  '.gguf',
  '.bin',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.lock',
]);

export function EMPTY_FILE_INDEX(): OrbitFileIndex {
  return {
    updatedAt: '',
    files: [],
    chunks: [],
    totalBytes: 0,
    skippedCount: 0,
  };
}

export function shouldIgnoreWorkspacePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').trim();
  if (!normalized) return true;
  const segments = normalized.split('/').filter(Boolean);
  for (let i = 0; i < segments.length - 1; i += 1) {
    if (IGNORED_PATH_SEGMENTS.has(segments[i].toLowerCase())) {
      return true;
    }
  }
  const baseName = segments[segments.length - 1] ?? '';
  if (
    baseName === 'package-lock.json' ||
    baseName === 'yarn.lock' ||
    baseName === 'pnpm-lock.yaml'
  ) {
    return true;
  }
  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx !== -1) {
    const ext = baseName.slice(dotIdx).toLowerCase();
    if (BINARY_EXTENSIONS.has(ext)) return true;
  }
  return false;
}

export interface IndexableFileInput {
  path: string;
  name: string;
  sizeBytes: number;
  content: string;
}

/**
 * Pure bounded text indexer: skips ignored dirs/binaries/oversized files,
 * chunks text by line boundaries, and stops cleanly before hitting the local RAM/storage cap.
 */
export function indexTextFiles(
  inputs: IndexableFileInput[],
  options?: { maxFileBytes?: number; maxTotalBytes?: number; chunkChars?: number }
): OrbitFileIndex {
  const maxFileBytes = options?.maxFileBytes ?? MAX_INDEXED_FILE_BYTES;
  const maxTotalBytes = options?.maxTotalBytes ?? MAX_TOTAL_INDEX_BYTES;
  const chunkChars = options?.chunkChars ?? INDEX_CHUNK_CHARS;
  const now = new Date().toISOString();

  const files: OrbitIndexedFileMeta[] = [];
  const chunks: OrbitIndexedChunk[] = [];
  let totalBytes = 0;
  let skippedCount = 0;

  for (const item of inputs) {
    const relPath = (item.path || item.name).replace(/\\/g, '/').trim();
    if (!relPath || shouldIgnoreWorkspacePath(relPath)) {
      skippedCount += 1;
      continue;
    }
    if (item.sizeBytes > maxFileBytes || /\u0000/.test(item.content.slice(0, 512))) {
      skippedCount += 1;
      continue;
    }

    const content = item.content.replace(/\r\n/g, '\n');
    const approxBytes = content.length;
    if (totalBytes + approxBytes > maxTotalBytes) {
      skippedCount += 1;
      continue;
    }

    const lines = content.split('\n');
    let chunkIndex = 0;
    let currentLines: string[] = [];
    let currentLen = 0;
    let startLine = 1;

    const flushChunk = (endLine: number) => {
      if (currentLines.length === 0) return;
      chunks.push({
        id: `${relPath}#${chunkIndex}`,
        filePath: relPath,
        fileName: item.name,
        chunkIndex,
        startLine,
        endLine,
        text: currentLines.join('\n'),
      });
      chunkIndex += 1;
      currentLines = [];
      currentLen = 0;
      startLine = endLine + 1;
    };

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (currentLen + line.length + 1 > chunkChars && currentLines.length > 0) {
        flushChunk(i);
      }
      currentLines.push(line);
      currentLen += line.length + 1;
    }
    flushChunk(lines.length);

    files.push({
      path: relPath,
      name: item.name,
      sizeBytes: item.sizeBytes,
      chunkCount: chunkIndex,
      updatedAt: now,
    });
    totalBytes += approxBytes;
  }

  return {
    updatedAt: now,
    files,
    chunks,
    totalBytes,
    skippedCount,
  };
}

export async function indexBrowserFileList(fileList: FileList | File[]): Promise<OrbitFileIndex> {
  const arr = Array.from(fileList);
  const loaded: IndexableFileInput[] = [];

  for (const file of arr) {
    const relPath =
      ((file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name).trim();
    if (shouldIgnoreWorkspacePath(relPath)) {
      loaded.push({ path: relPath, name: file.name, sizeBytes: file.size, content: '' });
      continue;
    }
    if (file.size > MAX_INDEXED_FILE_BYTES) {
      loaded.push({ path: relPath, name: file.name, sizeBytes: file.size, content: '' });
      continue;
    }
    try {
      const text = await file.text();
      loaded.push({ path: relPath, name: file.name, sizeBytes: file.size, content: text });
    } catch {
      // Skip unreadable file
    }
  }

  return indexTextFiles(loaded);
}

/**
 * Extracts explicit `@file` / `@path/to/file.ts` tokens from a prompt.
 */
export function extractAtFileMentions(prompt: string): string[] {
  const matches = prompt.match(/(?:^|\s)@([A-Za-z0-9_./-]+)/g) ?? [];
  return Array.from(
    new Set(
      matches
        .map((m) => m.trim().slice(1).toLowerCase())
        .filter((token) => token.length >= 2)
    )
  );
}

/**
 * Searches indexed files by explicit `@file` mentions and prompt keywords,
 * returning bounded top matching chunks without blowing context limits.
 */
export function searchIndexedFiles(
  index: OrbitFileIndex,
  prompt: string,
  limit = 4
): OrbitIndexedChunk[] {
  if (!index || index.chunks.length === 0) return [];

  const mentions = extractAtFileMentions(prompt);
  const words = prompt
    .toLowerCase()
    .replace(/@[a-z0-9_./-]+/g, ' ')
    .split(/[^a-z0-9_]+/)
    .filter((w) => w.length >= 3);

  const scored: Array<{ chunk: OrbitIndexedChunk; score: number }> = [];

  for (const chunk of index.chunks) {
    let score = 0;
    const pathLower = chunk.filePath.toLowerCase();
    const nameLower = chunk.fileName.toLowerCase();
    const textLower = chunk.text.toLowerCase();

    for (const mention of mentions) {
      if (nameLower === mention || pathLower.endsWith(`/${mention}`) || pathLower === mention) {
        score += 40 - chunk.chunkIndex;
      } else if (pathLower.includes(mention) || nameLower.includes(mention)) {
        score += 22 - chunk.chunkIndex;
      }
    }

    for (const word of words) {
      if (nameLower.includes(word)) score += 6;
      else if (pathLower.includes(word)) score += 4;
      if (textLower.includes(word)) score += 3;
    }

    if (score > 0) {
      scored.push({ chunk, score });
    }
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.chunk);
}

export function loadFileIndex(): OrbitFileIndex {
  if (typeof window === 'undefined') return EMPTY_FILE_INDEX();
  try {
    const raw = window.localStorage.getItem(FILE_INDEX_STORAGE_KEY);
    if (!raw) return EMPTY_FILE_INDEX();
    const parsed = JSON.parse(raw) as Partial<OrbitFileIndex>;
    if (!Array.isArray(parsed.files) || !Array.isArray(parsed.chunks)) return EMPTY_FILE_INDEX();
    return {
      updatedAt: parsed.updatedAt || '',
      files: parsed.files,
      chunks: parsed.chunks,
      totalBytes: Number(parsed.totalBytes) || 0,
      skippedCount: Number(parsed.skippedCount) || 0,
    };
  } catch {
    return EMPTY_FILE_INDEX();
  }
}

export function saveFileIndex(index: OrbitFileIndex): void {
  if (typeof window === 'undefined') return;
  try {
    if (index.files.length === 0) {
      window.localStorage.removeItem(FILE_INDEX_STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(FILE_INDEX_STORAGE_KEY, JSON.stringify(index));
  } catch {
    // Trim chunks if storage is tight while keeping metadata
    try {
      const trimmed: OrbitFileIndex = {
        ...index,
        chunks: index.chunks.slice(0, 120),
      };
      window.localStorage.setItem(FILE_INDEX_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
      // ignore
    }
  }
}

export function clearFileIndex(): OrbitFileIndex {
  const empty = EMPTY_FILE_INDEX();
  saveFileIndex(empty);
  return empty;
}
