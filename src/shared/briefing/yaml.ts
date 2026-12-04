import { LineCounter, isAlias, isMap, isScalar, isSeq, parseDocument, type Node as YamlNode } from 'yaml';

/**
 * front matter 和 ```decision 块共用的 YAML 读取：解析成带行号的简单树，
 * 行号已换算成整份源文件的行号。不支持锚点和别名（*name）。
 */
export type YValue = YMap | YSeq | YScalar;

export interface YMap {
  kind: 'map';
  entries: YEntry[];
  line: number;
}

export interface YSeq {
  kind: 'seq';
  items: YValue[];
  line: number;
}

export interface YScalar {
  kind: 'scalar';
  /** 按 YAML 1.2 core schema 得到的值；空值为 null。 */
  value: string | number | boolean | null;
  /** 原文写法（数字、布尔值按原样转成字符串，例如 options: [1, 3, 7] 的 label 是 "1"）。null 时为空串。 */
  text: string;
  line: number;
}

export interface YEntry {
  key: string;
  line: number;
  value: YValue;
}

export type YamlResult =
  | { ok: true; root: YValue | null }
  | { ok: false; message: string; line: number };

/** 常见 YAML 错误换成中文说明，其余保留原文。 */
const ERROR_TEXT: Record<string, string> = {
  BLOCK_AS_IMPLICIT_KEY: '值里出现了「: 」，被当成了嵌套的字段',
  DUPLICATE_KEY: '同一个字段写了两次',
  MULTIPLE_DOCS: '出现了多余的 ---',
  BAD_INDENT: '缩进不对',
  MISSING_CHAR: '缺少配对的括号或引号',
  UNEXPECTED_TOKEN: '出现了无法识别的符号',
};

class AliasError extends Error {
  constructor(readonly offset: number) {
    super('alias');
  }
}

/**
 * @param text YAML 文本
 * @param firstLine text 第一行在整份源文件里的行号
 */
export function parseYaml(text: string, firstLine: number): YamlResult {
  const lineCounter = new LineCounter();
  const doc = parseDocument(text, { lineCounter, prettyErrors: false, uniqueKeys: true });
  const lineOf = (offset: number): number => firstLine - 1 + Math.max(1, lineCounter.linePos(offset).line);

  const first = doc.errors[0];
  if (first) {
    const known = ERROR_TEXT[first.code];
    return {
      ok: false,
      message: known ? `${known}（${first.message}）` : first.message,
      line: lineOf(first.pos[0]),
    };
  }

  const convert = (node: YamlNode | null, fallbackOffset: number): YValue => {
    if (node === null) return { kind: 'scalar', value: null, text: '', line: lineOf(fallbackOffset) };
    const offset = node.range?.[0] ?? fallbackOffset;
    if (isAlias(node)) throw new AliasError(offset);
    const line = lineOf(offset);
    if (isMap(node)) {
      const entries: YEntry[] = [];
      for (const pair of node.items) {
        const keyNode = pair.key as YamlNode | null;
        const keyOffset = keyNode?.range?.[0] ?? offset;
        if (keyNode && isAlias(keyNode)) throw new AliasError(keyOffset);
        const key = keyNode && isScalar(keyNode) ? scalarText(keyNode.value, keyNode.source) : String(keyNode ?? '');
        const valueOffset = keyNode?.range?.[1] ?? keyOffset;
        entries.push({ key, line: lineOf(keyOffset), value: convert(pair.value as YamlNode | null, valueOffset) });
      }
      return { kind: 'map', entries, line };
    }
    if (isSeq(node)) {
      return { kind: 'seq', items: node.items.map((item) => convert(item as YamlNode | null, offset)), line };
    }
    if (isScalar(node)) {
      const v = node.value;
      const value = typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' ? v : null;
      return { kind: 'scalar', value, text: scalarText(value, node.source), line };
    }
    return { kind: 'scalar', value: null, text: '', line };
  };

  try {
    return { ok: true, root: doc.contents === null ? null : convert(doc.contents as YamlNode, 0) };
  } catch (e) {
    if (e instanceof AliasError) {
      return { ok: false, message: '不支持 YAML 的锚点和别名（&name、*name），请把内容直接写出来', line: lineOf(e.offset) };
    }
    throw e;
  }
}

function scalarText(value: unknown, source: string | undefined): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  return source ?? String(value);
}

/** 把 YMap 转成按 key 查找的表（重复 key 已被 YAML 解析器拒绝）。 */
export function entriesOf(map: YMap): Map<string, YEntry> {
  return new Map(map.entries.map((e) => [e.key, e]));
}

/** 空值（`key:` 或 `key: null`）视为没写。 */
export function isEmptyValue(v: YValue | undefined): boolean {
  return v === undefined || (v.kind === 'scalar' && v.value === null);
}

/** 读取字符串：标量都按原文转成字符串并去掉首尾空白；不是标量返回 undefined。 */
export function scalarString(v: YValue): string | undefined {
  return v.kind === 'scalar' ? v.text.trim() : undefined;
}
