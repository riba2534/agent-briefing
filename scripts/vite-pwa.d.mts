// vite-pwa.mjs 的类型声明（tsconfig 不检查 .mjs）。
import type { Plugin } from 'vite';

export interface BuildFile {
  /** 产物相对 dist/web 的路径（public 文件加 public/ 前缀），用 / 分隔。 */
  name: string;
  content: string | Uint8Array;
}

export function computeBuildId(files: readonly BuildFile[]): string;
export function precacheList(outputNames: readonly string[], publicNames: readonly string[]): string[];
export function injectBuildMeta(html: string, build: string): string;
export function pwaBuild(): Plugin;
