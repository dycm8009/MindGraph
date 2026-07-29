import * as fs from 'fs';
import * as path from 'path';
import ignore, { Ignore } from 'ignore';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ScanOptions {
  rootPath: string;
  extensions?: string[];
  ignorePatterns?: string[];
  maxSize?: number; // bytes, default 1 MB
}

export interface ScannedFile {
  path: string; // absolute path
  relativePath: string; // relative to root
  language: string;
  size: number;
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const DEFAULT_EXTENSIONS = [
  // C / C++
  '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hxx', '.hh', '.inl',
  // TypeScript / JavaScript
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs',
  // Python
  '.py', '.pyi',
  // Rust
  '.rs',
  // Go
  '.go',
  // Java
  '.java',
];

const DEFAULT_IGNORE_PATTERNS = [
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'build',
  'dist',
  'out',
  'target',
  'vendor',
  '__pycache__',
  '.venv',
  'venv',
  '.tox',
  '.mypy_cache',
  '.pytest_cache',
  '.cache',
  'coverage',
  '.next',
  '.nuxt',
  'bower_components',
  '.idea',
  '.vscode',
  '*.min.js',
  '*.min.css',
  '*.map',
  '*.lock',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
];

const DEFAULT_MAX_SIZE = 1024 * 1024; // 1 MB

const EXTENSION_LANGUAGE_MAP: Record<string, string> = {
  '.c': 'c',
  '.h': 'c', // could be C or C++; default to C, refined by content
  '.cc': 'cpp',
  '.cpp': 'cpp',
  '.cxx': 'cpp',
  '.hpp': 'cpp',
  '.hxx': 'cpp',
  '.hh': 'cpp',
  '.inl': 'cpp',
  '.ts': 'typescript',
  '.tsx': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.pyi': 'python',
  '.rs': 'rust',
  '.go': 'go',
  '.java': 'java',
};

// Binary file extensions to always skip
const BINARY_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.bmp', '.ico', '.svg',
  '.woff', '.woff2', '.ttf', '.eot', '.otf',
  '.zip', '.tar', '.gz', '.bz2', '.xz', '.7z', '.rar',
  '.exe', '.dll', '.so', '.dylib', '.o', '.a', '.lib',
  '.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx',
  '.mp3', '.mp4', '.avi', '.mov', '.wav', '.flac',
  '.wasm', '.class', '.jar', '.pyc', '.pyd',
  '.db', '.sqlite', '.sqlite3',
  '.bin', '.dat', '.iso', '.dmg',
]);

// ---------------------------------------------------------------------------
// Language Detection
// ---------------------------------------------------------------------------

/**
 * Detect the programming language of a file based on its extension.
 * For `.h` files, attempts a heuristic content-based check to distinguish
 * C from C++ headers.
 */
export function detectLanguage(filePath: string, content?: string): string {
  const ext = path.extname(filePath).toLowerCase();

  // Special handling for .h files: check content for C++ indicators
  if (ext === '.h' && content) {
    const cppIndicators = [
      /\bclass\s+\w+/,
      /\bnamespace\s+\w+/,
      /\btemplate\s*</,
      /\bvirtual\s+/,
      /\bpublic\s*:/,
      /\bprivate\s*:/,
      /\bprotected\s*:/,
      /#include\s*<\w+>/, // C++ standard library includes like <vector>
      /\bstd::/,
      /\bconstexpr\s+/,
      /\bnullptr\b/,
      /->\s*\w+\s*\(/,
    ];
    if (cppIndicators.some((re) => re.test(content))) {
      return 'cpp';
    }
  }

  return EXTENSION_LANGUAGE_MAP[ext] ?? 'unknown';
}

// ---------------------------------------------------------------------------
// Filesystem helpers
// ---------------------------------------------------------------------------

function isBinaryFile(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  if (BINARY_EXTENSIONS.has(ext)) return true;

  // Read first 512 bytes and check for null bytes (binary indicator)
  try {
    const fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(512);
    const bytesRead = fs.readSync(fd, buf, 0, 512, 0);
    fs.closeSync(fd);
    if (bytesRead === 0) return false;
    for (let i = 0; i < bytesRead; i++) {
      if (buf[i] === 0) return true;
    }
  } catch {
    // If we can't read it, skip it
    return true;
  }
  return false;
}

function buildIgnoreFilter(patterns: string[]): Ignore {
  const ig = ignore();
  ig.add(patterns);
  return ig;
}

// ---------------------------------------------------------------------------
// Scanner
// ---------------------------------------------------------------------------

/**
 * Recursively scan a directory tree and return all source files that match
 * the configured extensions and are not ignored.
 */
export function scanFiles(options: ScanOptions): ScannedFile[] {
  const {
    rootPath,
    extensions = DEFAULT_EXTENSIONS,
    ignorePatterns = DEFAULT_IGNORE_PATTERNS,
    maxSize = DEFAULT_MAX_SIZE,
  } = options;

  const resolvedRoot = path.resolve(rootPath);
  const extSet = new Set(extensions.map((e) => e.toLowerCase()));
  const ig = buildIgnoreFilter(ignorePatterns);

  // Also load .gitignore from the root if it exists
  const gitignorePath = path.join(resolvedRoot, '.gitignore');
  if (fs.existsSync(gitignorePath)) {
    try {
      const gitignoreContent = fs.readFileSync(gitignorePath, 'utf-8');
      ig.add(gitignoreContent);
    } catch {
      // Ignore read errors for .gitignore
    }
  }

  const results: ScannedFile[] = [];

  function walk(dir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return; // Permission denied or other read error
    }

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relativePath = path.relative(resolvedRoot, fullPath);

      // Check ignore patterns (ignore package expects relative paths)
      if (ig.ignores(relativePath)) continue;

      if (entry.isDirectory()) {
        // Skip hidden directories and known non-source dirs quickly
        if (entry.name.startsWith('.') && entry.name !== '.') continue;
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (!extSet.has(ext)) continue;

        // Check file size
        let stat: fs.Stats;
        try {
          stat = fs.statSync(fullPath);
        } catch {
          continue;
        }
        if (stat.size > maxSize) continue;
        if (stat.size === 0) continue;

        // Skip binary files
        if (isBinaryFile(fullPath)) continue;

        results.push({
          path: fullPath,
          relativePath,
          language: detectLanguage(fullPath),
          size: stat.size,
        });
      }
    }
  }

  walk(resolvedRoot);

  // Sort by relative path for deterministic output
  results.sort((a, b) => a.relativePath.localeCompare(b.relativePath));

  return results;
}
