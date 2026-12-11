/**
 * 盒子内置库的实际文件。构建时（scripts/vite-box-lib.mjs）文件名带上内容哈希，另写清单 dist/web/box-lib/manifest.json。
 * - 盒子模板（document.ts）里用带哈希的地址：内容永远不变，缓存一年（immutable）；升级库之后地址跟着变。
 * - 给 Agent 的固定地址 /box-lib/echarts.min.js、/box-lib/mermaid.min.js 返回同样的内容，缓存一天（app.ts）。
 * 没有清单（前端没构建、更早的构建）时都用固定名。
 */
import fs from 'node:fs';
import path from 'node:path';
import { BOX_LIB_MANIFEST, BOX_LIB_PREFIX, BOX_LIBS } from '../../shared/box';

/** 固定名 → 实际的文件名（带哈希；没有清单时就是固定名）。 */
export type BoxLibFiles = Readonly<Record<string, string>>;

/** 只认清单里像文件名的值：不能带路径。 */
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*\.js$/;

export function loadBoxLibs(webDistDir: string): BoxLibFiles {
  const files: Record<string, string> = Object.fromEntries(BOX_LIBS.map((l) => [l.file, l.file]));
  let manifest: unknown;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(webDistDir, BOX_LIB_PREFIX.slice(1), BOX_LIB_MANIFEST), 'utf8'));
  } catch {
    return files;
  }
  for (const lib of BOX_LIBS) {
    const name = (manifest as Record<string, unknown> | null)?.[lib.file];
    if (typeof name === 'string' && FILE_RE.test(name)) files[lib.file] = name;
  }
  return files;
}

/** 带哈希的文件名（缓存一年）。 */
export function hashedBoxLibs(files: BoxLibFiles): Set<string> {
  return new Set(Object.entries(files).filter(([fixed, real]) => fixed !== real).map(([, real]) => real));
}
