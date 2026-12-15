import type { DanbooruCategory, TagTuple } from '../types';

/**
 * 紧凑行式编码（TSV 变体）：
 * 每行格式为 `en\tzh\tcat\tpostCount`，行间以 `\n` 分隔。
 * 相比旧版 `JSON.parse("[[...],...]")` 省去 33.7 万行数组括号、引号与双层 JSON 转义，
 * 产物 HTML 体积可缩减约 25%~30%，且浏览器端单次扫描解码更快。
 */

function escapeField(s: string): string {
  // 快速路径：绝大多数标签不含控制字符或反斜杠
  if (!/[\\\t\n\r]/.test(s)) return s;
  return s
    .replace(/\\/g, '\\\\')
    .replace(/\t/g, '\\t')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r');
}

function unescapeField(s: string): string {
  if (!s.includes('\\')) return s;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\' && i + 1 < s.length) {
      const next = s[++i]!;
      if (next === 't') out += '\t';
      else if (next === 'n') out += '\n';
      else if (next === 'r') out += '\r';
      else out += next;
    } else {
      out += ch;
    }
  }
  return out;
}

/** 将 TagTuple[] 编码为紧凑字符串 */
export function encodeTagData(rows: readonly TagTuple[]): string {
  const lines = new Array<string>(rows.length);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    lines[i] = `${escapeField(row[0])}\t${escapeField(row[1])}\t${row[2]}\t${row[3]}`;
  }
  return lines.join('\n');
}

/** 将紧凑字符串无损解码为 TagTuple[] */
export function decodeTagData(raw: string): TagTuple[] {
  if (!raw) return [];
  const lines = raw.split('\n');
  const out = new Array<TagTuple>(lines.length);
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line) continue;
    const t1 = line.indexOf('\t');
    const t2 = line.indexOf('\t', t1 + 1);
    const t3 = line.indexOf('\t', t2 + 1);
    if (t1 < 0 || t2 < 0 || t3 < 0) continue;
    const en = unescapeField(line.slice(0, t1));
    const zh = unescapeField(line.slice(t1 + 1, t2));
    const cat = Number(line.slice(t2 + 1, t3)) as DanbooruCategory;
    const pc = Number(line.slice(t3 + 1));
    out[count++] = [en, zh, cat, pc];
  }
  out.length = count;
  return out;
}

/** 生成可安全内联到 <script> 中的 JS 字符串字面量赋值语句 */
export function encodeInlineTagScript(rows: readonly TagTuple[]): string {
  const payload = encodeTagData(rows);
  const literal = JSON.stringify(payload)
    .replace(/<\/script/gi, '\\u003c/script')
    .replace(/<!--/g, '\\u003c!--')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
  return `window.__RAW_TAGS_DATA__ = ${literal};`;
}
