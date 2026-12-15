/**
 * TypeScript 构建与校验脚本：
 *   npm run build   (tsx tools/build.ts)          模板 + TS(esbuild) + tag.sqlite → ai-prompt-supermarket.html
 *   npm run check   (tsx tools/build.ts --check)  只读校验产物一致性、紧凑数据无损还原与脚本语法
 *   npm run stats   (tsx tools/build.ts --stats)  仅打印数据源统计
 *
 * 读取 tag.sqlite 优先使用 Node 22.13+ 内置 node:sqlite；
 * 若运行在旧版 Node 上，则自动尝试调用系统 python3 的标准库 sqlite3 兜底读取。
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import vm from 'node:vm';
import { build as esbuild } from 'esbuild';
import { decodeTagData, encodeInlineTagScript } from '../src/core/codec';
import { tagKey } from '../src/core/parser';
import type { DanbooruCategory, TagTuple } from '../src/types';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = 'tag.sqlite';
export const SOURCE_QUERY =
  'SELECT name, cn_name, category, post_count FROM tags ORDER BY post_count DESC, rowid ASC';
export const TEMPLATE = 'src/template.html';
export const STYLE = 'src/style.css';
export const ENTRY = 'src/main.ts';
export const OUTPUT = 'ai-prompt-supermarket.html';

const STYLE_MARKER = /^\/\*__STYLE_CSS__\*\/$/m;
const DATA_MARKER = /^\/\*__RAW_TAGS_DATA__\*\/$/m;
const BUNDLE_MARKER = /^\/\*__APP_BUNDLE__\*\/$/m;

export const paths = {
  source: resolve(ROOT, SOURCE),
  template: resolve(ROOT, TEMPLATE),
  style: resolve(ROOT, STYLE),
  entry: resolve(ROOT, ENTRY),
  output: resolve(ROOT, OUTPUT)
};

function assert(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Error(`构建失败：${msg}`);
}

function assertUniqueMarker(text: string, marker: RegExp, desc: string): void {
  const globalRe = new RegExp(marker.source, marker.flags.includes('g') ? marker.flags : `${marker.flags}g`);
  const matches = text.match(globalRe);
  assert(matches && matches.length > 0, `${TEMPLATE} 缺少占位行：${desc}`);
  assert(matches.length === 1, `${TEMPLATE} 有多个重复占位行：${desc}`);
}

interface SqliteRow {
  name: string;
  cn_name: string;
  category: DanbooruCategory;
  post_count: number;
}

export async function readSource(dbPath = paths.source): Promise<TagTuple[]> {
  assert(existsSync(dbPath), `找不到数据源 ${dbPath}（请将 tag.sqlite 放在项目根目录）`);

  // 1) 优先使用 Node 22.13+ 内置 node:sqlite
  try {
    const mod = (await import('node:sqlite' as string)) as {
      DatabaseSync: new (path: string, opts?: { readOnly?: boolean }) => {
        prepare: (sql: string) => { all: () => SqliteRow[] };
        close: () => void;
      };
    };
    const db = new mod.DatabaseSync(dbPath, { readOnly: true });
    try {
      return db.prepare(SOURCE_QUERY).all().map(r => [r.name, r.cn_name, r.category, r.post_count] as TagTuple);
    } finally {
      db.close();
    }
  } catch {
    // 2) 旧版 Node 环境：降级调用 python3 内置 sqlite3 模块读取
    try {
      const py = [
        'import json, sqlite3, sys',
        'conn = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)',
        `rows = conn.execute(${JSON.stringify(SOURCE_QUERY)}).fetchall()`,
        'conn.close()',
        'sys.stdout.write(json.dumps(rows, ensure_ascii=False))'
      ].join('\n');
      const out = execFileSync('python3', ['-c', py, dbPath], {
        encoding: 'utf8',
        maxBuffer: 256 * 1024 * 1024
      });
      return JSON.parse(out) as TagTuple[];
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      throw new Error(
        `读取 ${SOURCE} 失败：当前 Node ${process.version} 不支持 node:sqlite，且 python3 兜底失败（${msg}）。请升级至 Node 22.13+。`
      );
    }
  }
}

export interface DataStats {
  schemaVersion: number;
  source: string;
  rows: number;
  categories: Record<number, number>;
  sha256: string;
  chineseNames: {
    duplicateNames: number;
    tagsWithDuplicateNames: number;
    maxCandidates: number;
  };
  chineseNamesWithCommaOrSemicolon: number;
  chineseNamesWithComma: number;
  chineseNamesWithSemicolon: number;
}

export function analyze(rows: readonly TagTuple[]): DataStats {
  const keys = new Set<string>();
  const names = new Map<string, number>();
  const categories: Record<number, number> = {};
  let punctuation = 0;
  let commas = 0;
  let semicolons = 0;

  for (const row of rows) {
    assert(Array.isArray(row) && row.length === 4, '数据行必须是 [en,zh,category,count]');
    const [en, zh, cat, count] = row;
    assert(typeof en === 'string' && en.trim().length > 0 && typeof zh === 'string', '英文名不能为空，中文名必须是字符串');
    assert([0, 1, 3, 4, 5].includes(cat) && Number.isFinite(count) && count >= 0, '分类号只能是 0/1/3/4/5，count 必须是非负数');
    const k = tagKey(en);
    assert(!keys.has(k), `重复的 tagKey: ${en}`);
    keys.add(k);
    categories[cat] = (categories[cat] ?? 0) + 1;
    if (zh.trim()) names.set(zh, (names.get(zh) ?? 0) + 1);
    if (/[,，;；]/.test(zh)) punctuation++;
    if (/[,，]/.test(zh)) commas++;
    if (/[;；]/.test(zh)) semicolons++;
  }

  const counts = [...names.values()];
  return {
    schemaVersion: 2,
    source: SOURCE,
    rows: rows.length,
    categories,
    sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
    chineseNames: {
      duplicateNames: counts.filter(n => n > 1).length,
      tagsWithDuplicateNames: counts.filter(n => n > 1).reduce((a, b) => a + b, 0),
      maxCandidates: counts.reduce((a, b) => Math.max(a, b), 0)
    },
    chineseNamesWithCommaOrSemicolon: punctuation,
    chineseNamesWithComma: commas,
    chineseNamesWithSemicolon: semicolons
  };
}

export async function bundleApp(): Promise<string> {
  const result = await esbuild({
    entryPoints: [paths.entry],
    bundle: true,
    format: 'iife',
    target: 'es2020',
    platform: 'browser',
    write: false,
    minify: true,
    legalComments: 'none'
  });
  const file = result.outputFiles?.[0];
  assert(file, 'esbuild 未产出打包内容');
  return file.text
    .replace(/<\/script/gi, '\\u003c/script')
    .replace(/<!--/g, '\\u003c!--');
}

export async function renderHtml(rows: readonly TagTuple[]): Promise<string> {
  let html = readFileSync(paths.template, 'utf8');
  assertUniqueMarker(html, STYLE_MARKER, STYLE);
  assertUniqueMarker(html, DATA_MARKER, '/*__RAW_TAGS_DATA__*/');
  assertUniqueMarker(html, BUNDLE_MARKER, '/*__APP_BUNDLE__*/');

  const styleText = readFileSync(paths.style, 'utf8').trimEnd();
  const dataScript = encodeInlineTagScript(rows);
  const appBundle = (await bundleApp()).trimEnd();

  html = html.replace(STYLE_MARKER, () => styleText);
  html = html.replace(DATA_MARKER, () => dataScript);
  html = html.replace(BUNDLE_MARKER, () => appBundle);

  assert(!DATA_MARKER.test(html), '数据占位行未被替换');
  assert(!BUNDLE_MARKER.test(html), '脚本占位行未被替换');
  return html;
}

export async function buildHtml(dbPath = paths.source): Promise<{ html: string; stats: DataStats }> {
  const rows = await readSource(dbPath);
  const stats = analyze(rows);
  const html = await renderHtml(rows);
  writeFileSync(paths.output, html, 'utf8');
  return { html, stats };
}

function sameRows(a: readonly TagTuple[], b: readonly TagTuple[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const ra = a[i]!;
    const rb = b[i]!;
    if (ra[0] !== rb[0] || ra[1] !== rb[1] || ra[2] !== rb[2] || ra[3] !== rb[3]) return false;
  }
  return true;
}

export async function checkHtml(dbPath = paths.source): Promise<{ stats: DataStats }> {
  const rows = await readSource(dbPath);
  const expected = await renderHtml(rows);
  assert(existsSync(paths.output), `找不到产物 ${OUTPUT}，请先运行 npm run build`);
  assert(readFileSync(paths.output, 'utf8') === expected, `${OUTPUT} 与模板 / 源码 / 源数据不一致，请重新运行 npm run build`);

  const inline = expected.match(/^window\.__RAW_TAGS_DATA__ = (".*");$/m);
  assert(inline && inline[1], '产物里找不到内联数据行');
  const rawString = JSON.parse(inline[1]) as string;
  const decoded = decodeTagData(rawString);
  assert(sameRows(decoded, rows), '紧凑编码解码后的数据与源数据不一致');

  const scriptRe = /<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptRe.exec(expected))) {
    new vm.Script(m[1]!);
  }
  return { stats: analyze(rows) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const flag = (process.argv[2] ?? '').replace(/^--?/, '') || 'build';
  assert(['build', 'check', 'stats'].includes(flag), 'Usage: tsx tools/build.ts [--check|--stats]');

  if (flag === 'stats') {
    const stats = analyze(await readSource());
    console.log(JSON.stringify(stats, null, 2));
  } else if (flag === 'check') {
    const result = await checkHtml();
    console.log(JSON.stringify(result.stats, null, 2));
    console.log(`PASS: ${OUTPUT} 与模板 + TS 源码 + 源数据逐字符一致，紧凑数据无损解码，脚本语法通过`);
  } else {
    const built = await buildHtml();
    console.log(JSON.stringify(built.stats, null, 2));
    console.log(
      `BUILD: ${TEMPLATE} + ${ENTRY} + ${SOURCE} → ${OUTPUT} (${(built.html.length / 1048576).toFixed(2)}MB, ${built.stats.rows} rows)`
    );
  }
}
