// vite-box-lib.mjs 的类型声明（tsconfig 不检查 .mjs）。
import type { Plugin } from 'vite';

export function boxLibFiles(root?: string): { file: string; path: string }[];
export function hashedLibName(file: string, content: string | Uint8Array): string;
export function boxLib(): Plugin;
