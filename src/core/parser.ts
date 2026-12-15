import type { PromptEntry, Side, TagRecord } from '../types';

/* ============ 标识符归一化、括号转义与提示词回填解析（纯函数）============ */

/** 标签唯一身份：忽略大小写，连续下划线与空白折叠为单个空格；保留连字符、括号等字符 */
export const tagKey = (s: string): string =>
  String(s).trim().toLowerCase().replace(/[_\s]+/g, ' ');

/** 中文文本归一化（保留下划线，折叠空白） */
export const textKey = (s: string): string =>
  String(s).trim().toLowerCase().replace(/\s+/g, ' ');

/** 搜索归一化：下划线与空白统一折叠为单个空格，保证中英搜索规则一致 */
export const searchKey = (s: string): string =>
  String(s).trim().toLowerCase().replace(/[_\s]+/g, ' ');

export const separator = (ch: string): boolean => /[,，;；\n]/.test(ch);

/**
 * Danbooru/WebUI 把裸括号当成权重语法，所以标签名里的括号输出时写成 \( \)，
 * 回填时再把 \( \) \\ 还原成真实字符。
 */
export function escapePromptLabel(label: string): string {
  return String(label).replace(/[\\()]/g, '\\$&');
}

export function unescapePromptLabel(label: string): string {
  return String(label).replace(/\\([\\()])/g, '$1');
}

/**
 * 扫描提示词文本并切分为 token 数组：
 * - 正确处理反斜杠转义 \( \) 与括号权重嵌套深度
 * - 优先消费 punctuationAliases 中含分隔符的最长已知标签名（允许别名后带空格再接分隔符）
 */
export function parsePromptTokens(
  text: string,
  punctuationAliases?: ReadonlyMap<string, readonly string[]>
): string[] {
  const out: string[] = [];
  let start = 0;
  let depth = 0;
  let escaped = false;
  let atStart = true;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (escaped) {
      escaped = false;
      atStart = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (atStart && !/\s/.test(ch) && punctuationAliases) {
      atStart = false;
      const aliases = punctuationAliases.get(ch.toLowerCase());
      if (aliases && aliases.length > 0) {
        const alias = aliases.find(name => {
          if (text.slice(i, i + name.length).toLowerCase() !== name) return false;
          // 允许别名前后（尤其是分隔符前）存在空格
          let nextIdx = i + name.length;
          while (nextIdx < text.length && /[ \t]/.test(text[nextIdx]!)) nextIdx++;
          return nextIdx === text.length || separator(text[nextIdx]!);
        });
        if (alias) {
          i += alias.length - 1;
          continue;
        }
      }
    }
    if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
    } else if (separator(ch) && depth === 0) {
      const token = text.slice(start, i).trim();
      if (token) out.push(token);
      start = i + 1;
      atStart = true;
    }
  }
  const tail = text.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

/**
 * 校验首尾一对括号是否真正包裹整个 token（忽略转义括号 \( \)）。
 * 防止 `(foo) (bar:1.2)` 被误判为单一权重包裹。
 */
function isWrappedByOuterParens(tok: string): boolean {
  if (tok.length < 2 || tok[0] !== '(' || tok[tok.length - 1] !== ')') return false;
  let depth = 0;
  let escaped = false;
  for (let i = 0; i < tok.length - 1; i++) {
    const ch = tok[i]!;
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth <= 0) return false;
    }
  }
  return !escaped && depth === 1;
}

export interface ParsedWeight {
  base: string;
  w: number;
}

/**
 * 解析 WebUI / NAI 权重语法：
 * - (tag:1.2) -> { base: 'tag', w: 1.2 }
 * - (tag)     -> { base: 'tag', w: 1.1 }
 * - 校验最外层括号严格配对，避免 `(a) (b:1.2)` 或 `\(tag\)` 误判
 */
export function parseWeight(tok: string): ParsedWeight | null {
  if (!isWrappedByOuterParens(tok)) return null;
  const inner = tok.slice(1, -1);
  const m = inner.match(/^([\s\S]+):(\d+(?:\.\d+)?)$/);
  if (m && m[1] !== undefined && m[2] !== undefined) {
    const w = Number(m[2]);
    if (Number.isFinite(w)) return { base: m[1].trim(), w };
  }
  const base = inner.trim();
  return base ? { base, w: 1.1 } : null;
}

export type ResolveTagFn = (label: string) => TagRecord | null;

export function parsePromptEntries(
  text: string,
  side: Side,
  resolveTagFn: ResolveTagFn,
  punctuationAliases?: ReadonlyMap<string, readonly string[]>
): PromptEntry[] {
  const out: PromptEntry[] = [];

  const add = (label: string, w: number | null): void => {
    const item = resolveTagFn(label);
    const weight = w === null || w === 1 ? null : w;
    if (item) {
      out.push({
        kind: 'known',
        key: tagKey(item.en),
        en: item.en,
        zh: item.zh,
        side,
        weight
      });
    } else {
      const clean = unescapePromptLabel(label);
      out.push({
        kind: 'raw',
        key: `raw:${clean}`,
        text: clean,
        side,
        weight
      });
    }
  };

  const parse = (token: string, weight: number | null = null): void => {
    const exact = resolveTagFn(token);
    if (exact) {
      add(token, weight);
      return;
    }
    const pw = parseWeight(token);
    if (pw) {
      const nextW = Math.round((weight ?? 1) * pw.w * 100) / 100;
      const parts = parsePromptTokens(pw.base, punctuationAliases);
      for (const part of parts) parse(part, nextW);
    } else {
      add(token, weight);
    }
  };

  for (const token of parsePromptTokens(text, punctuationAliases)) {
    parse(token);
  }
  return out;
}
