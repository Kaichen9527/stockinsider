import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * The desk must not depend on release-gate modules (design.md, "No gate imports").
 * Needed pure helpers are copied into desk/core instead.
 */
const DESK_ROOT = path.resolve(HERE);
const SELF = fileURLToPath(import.meta.url);
const LIB_ROOT = path.resolve(DESK_ROOT, '..');
const FORBIDDEN_FILES = [path.join(LIB_ROOT, 'vnext', 'runtime.ts'), path.join(LIB_ROOT, 'source-policy.ts')];
const FORBIDDEN_DIRS = [path.join(LIB_ROOT, 'opportunity-v3')];

const IMPORT_PATTERNS = [
  /\bimport\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?['"]([^'"]+)['"]/gu,
  /\bexport\s+(?:type\s+)?[^'"`;]*?\s+from\s+['"]([^'"]+)['"]/gu,
  /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
  /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/gu,
];

export function importSpecifiers(source: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//gu, '').replace(/^\s*\/\/.*$/gmu, '');
  const found = new Set<string>();
  for (const pattern of IMPORT_PATTERNS) for (const match of withoutComments.matchAll(pattern)) found.add(match[1]);
  return [...found];
}

function resolveSpecifier(specifier: string, fromFile: string): string | null {
  if (specifier.startsWith('@/')) return path.join(LIB_ROOT, '..', specifier.slice(2));
  if (specifier.startsWith('.')) return path.resolve(path.dirname(fromFile), specifier);
  return null; // bare package or node: builtin
}

export function isForbidden(resolved: string): boolean {
  const stem = resolved.replace(/\.(?:[cm]?[jt]sx?)$/u, '');
  if (FORBIDDEN_FILES.some((file) => stem === file.replace(/\.ts$/u, ''))) return true;
  return FORBIDDEN_DIRS.some((dir) => resolved === dir || resolved.startsWith(`${dir}${path.sep}`));
}

export function violationsIn(source: string, fromFile: string): string[] {
  return importSpecifiers(source).filter((specifier) => {
    const resolved = resolveSpecifier(specifier, fromFile);
    return resolved !== null && isForbidden(resolved);
  });
}

function deskSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return deskSourceFiles(full);
    // This file holds deliberately forbidden specifiers as scanner fixtures.
    if (full === SELF) return [];
    return /\.(?:[cm]?[jt]sx?)$/u.test(entry.name) ? [full] : [];
  });
}

test('no file under web/src/lib/desk imports a gate module', () => {
  const offenders: string[] = [];
  for (const file of deskSourceFiles(DESK_ROOT)) {
    const violations = violationsIn(fs.readFileSync(file, 'utf8'), file);
    if (violations.length) offenders.push(`${path.relative(LIB_ROOT, file)} -> ${violations.join(', ')}`);
  }
  assert.deepEqual(offenders, [], `desk must not import vnext/runtime.ts, source-policy.ts or opportunity-v3/**:\n${offenders.join('\n')}`);
});

test('the scanner sees the real forbidden targets (so a passing scan is meaningful)', () => {
  for (const file of FORBIDDEN_FILES) assert.ok(fs.existsSync(file), `${file} should exist`);
  for (const dir of FORBIDDEN_DIRS) assert.ok(fs.statSync(dir).isDirectory(), `${dir} should exist`);
  assert.ok(deskSourceFiles(DESK_ROOT).length >= 8, 'scanner must find the desk sources');
});

test('the scanner flags every import form that reaches a gate module', () => {
  const from = path.join(DESK_ROOT, 'core', 'x.ts');
  const bad = [
    "import { a } from '../../vnext/runtime.ts';",
    "import type { A } from '../../source-policy.ts';",
    "import '../../source-policy';",
    "export { a } from '../../opportunity-v3/index.ts';",
    "export * from '../../opportunity-v3/deep/thing.ts';",
    "const m = await import('../../vnext/runtime.ts');",
    "const r = require('../../opportunity-v3/x');",
    "import {\n  a,\n  b,\n} from '../../vnext/runtime.ts';",
    "import { a } from '@/lib/source-policy';",
    "import { a } from '@/lib/opportunity-v3/anything.ts';",
  ];
  for (const line of bad) assert.equal(violationsIn(line, from).length, 1, `should flag: ${line}`);
});

test('the scanner leaves allowed imports and comments alone', () => {
  const from = path.join(DESK_ROOT, 'core', 'x.ts');
  const good = [
    "import path from 'node:path';",
    "import { a } from './policy.ts';",
    "import { a } from '../../market-evidence.ts';",
    "import { a } from '../../vnext/launch-patterns.ts';",
    "import { a } from '../../source-policy-notes.ts';",
    "// import { a } from '../../source-policy.ts';",
    "/* import { a } from '../../vnext/runtime.ts'; */",
  ];
  for (const line of good) assert.deepEqual(violationsIn(line, from), [], `should allow: ${line}`);
});
