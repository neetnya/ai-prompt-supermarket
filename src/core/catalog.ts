import type { DanbooruCategory, DisplayTag, SearchHit, TagRecord, TagTuple } from '../types';
import {
  AUTO,
  AUTO_EXCLUDE,
  AUTO_RE,
  AUTO_SKIP,
  CURATED,
  CURATED_ZH,
  FORCE_CAT,
  NEG_WORDS,
  SUBS_RE
} from './rules';
import { searchKey, tagKey, textKey, unescapePromptLabel } from './parser';

export type CatEntry = DisplayTag | TagTuple;

function isTagTuple(t: CatEntry): t is TagTuple {
  return Array.isArray(t);
}

export function entryEn(t: CatEntry): string {
  return isTagTuple(t) ? t[0] : t.en;
}

export function entryZh(t: CatEntry): string {
  return isTagTuple(t) ? t[1] : t.zh;
}

export function isDefaultNeg(en: string): boolean {
  return NEG_WORDS.has(tagKey(en));
}

interface SearchIndexItem {
  readonly en: string;
  readonly zh: string;
  readonly enKey: string;
  readonly zhKey: string;
  readonly zhRawKey: string;
  readonly search: string;
}

const CURATED_ZH_BY_KEY = new Map<string, string>(
  Object.entries(CURATED_ZH).map(([en, zh]) => [tagKey(en), zh])
);

const SORTER_CURATED_CAT = new Map<string, string>();
for (const [cat, list] of Object.entries(CURATED)) {
  for (const en of list) {
    const k = tagKey(en);
    if (!SORTER_CURATED_CAT.has(k)) SORTER_CURATED_CAT.set(k, cat);
  }
}

const FORCE_CAT_BY_KEY = new Map<string, '角色' | '画师' | '版权/作品'>(
  Object.entries(FORCE_CAT).map(([en, cat]) => [tagKey(en), cat])
);

const AUTO_SKIP_BY_KEY = new Set<string>(
  [...AUTO_SKIP].map(en => tagKey(en))
);

export const ALL_CATEGORY_ID = '__全部__';
const SPEC_CAP: Readonly<Record<string, number>> = {
  '角色': 5000,
  '画师': 3000,
  '版权/作品': 3000
};
const GEN_CAP = 2500;
const ALL_TOP_LIMIT = 1000;

export class TagCatalog {
  readonly fullTags: readonly TagTuple[];
  readonly catMap: Record<string, CatEntry[]> = {};
  readonly fullCat: Record<string, CatEntry[]> = {};
  readonly allTags: DisplayTag[] = [];

  private matchMap = new Map<string, TagRecord>();
  private zhMatchMap = new Map<string, TagRecord[]>();
  private punctuationAliases = new Map<string, string[]>();
  private searchIndex: SearchIndexItem[] = [];

  private tagIndexReady = false;
  private zhIndexReady = false;
  private searchIndexReady = false;

  constructor(rows: readonly TagTuple[]) {
    this.fullTags = rows;
    this.buildCats();
  }

  get totalCount(): number {
    return this.fullTags.length;
  }

  get categoryNames(): string[] {
    return Object.keys(this.catMap);
  }

  private resolveCuratedZh(en: string, dbZh: string | null | undefined): string {
    const k = tagKey(en);
    return CURATED_ZH[en] ?? CURATED_ZH_BY_KEY.get(k) ?? (dbZh && dbZh.trim() ? dbZh : en);
  }

  private buildCats(): void {
    const genPools: Record<string, TagTuple[]> = {};
    const specPools: Record<'角色' | '画师' | '版权/作品', TagTuple[]> = {
      '角色': [],
      '画师': [],
      '版权/作品': []
    };
    const specForced: Record<'角色' | '画师' | '版权/作品', TagTuple[]> = {
      '角色': [],
      '画师': [],
      '版权/作品': []
    };

    const autoCats = Object.keys(AUTO);
    const curatedKeys = new Set<string>();
    const curatedRows = new Map<string, TagTuple>();

    for (const c of Object.keys(CURATED)) {
      this.catMap[c] = [];
      for (const en of CURATED[c]!) curatedKeys.add(tagKey(en));
    }
    for (const c of autoCats) genPools[c] = [];

    // 单次遍历全库：同步提取「全部」Top 1000（cat === 0，按构建期已排好的热度降序）
    const seenAll = new Set<string>();
    for (let i = 0; i < this.fullTags.length; i++) {
      const row = this.fullTags[i]!;
      const [name, cn, cat, pc] = row;
      const k = tagKey(name);

      if (curatedKeys.has(k) && !curatedRows.has(k)) {
        curatedRows.set(k, row);
      }

      if (cat === 0 && this.allTags.length < ALL_TOP_LIMIT && !seenAll.has(k)) {
        seenAll.add(k);
        this.allTags.push({
          en: name,
          zh: this.resolveCuratedZh(name, cn),
          pc
        });
      }

      const forced = FORCE_CAT[name] ?? FORCE_CAT_BY_KEY.get(k);
      if (forced) {
        specForced[forced].push(row);
        continue;
      }

      if (cat === 0) {
        if (/[(!]/.test(name) || AUTO_SKIP.has(name)) continue;
        const sp = name.replace(/_/g, ' ');
        for (let j = 0; j < autoCats.length; j++) {
          const c = autoCats[j]!;
          const ex = AUTO_EXCLUDE[c];
          if (ex && ex.test(name)) continue;
          if (AUTO_RE[c]!.test(sp)) genPools[c]!.push(row);
        }
      } else if (cat === 4) {
        specPools['角色'].push(row);
      } else if (cat === 1) {
        specPools['画师'].push(row);
      } else if (cat === 3) {
        specPools['版权/作品'].push(row);
      }
    }

    // 1) 精选词（翻译优先：人工补丁 > 数据库 > 英文原文）
    for (const [c, list] of Object.entries(CURATED)) {
      const target = this.catMap[c]!;
      for (const en of list) {
        const row = curatedRows.get(tagKey(en));
        target.push({
          en: row ? row[0] : en,
          zh: this.resolveCuratedZh(en, row?.[1]),
          pc: row ? row[3] : 0
        });
      }
    }

    // 2) General 自动归类：套用 CURATED_ZH 补丁、按热度排序、去重、截断预览上限
    for (const [c, pool] of Object.entries(genPools)) {
      const target = this.catMap[c]!;
      const have = new Set(target.map(x => tagKey(entryEn(x))));
      pool.sort((a, b) => b[3] - a[3]);
      for (let i = 0; i < pool.length; i++) {
        const row = pool[i]!;
        const k = tagKey(row[0]);
        if (!have.has(k)) {
          target.push({
            en: row[0],
            zh: this.resolveCuratedZh(row[0], row[1]),
            pc: row[3]
          });
          have.add(k);
        }
      }
      this.fullCat[c] = target.slice();
      if (target.length > GEN_CAP) this.catMap[c] = target.slice(0, GEN_CAP);
    }

    // 3) 角色/画师/版权：源数据已在构建期按 post_count DESC 排序，直接复用行引用
    for (const c of ['角色', '画师', '版权/作品'] as const) {
      const forced = specForced[c];
      const combined: TagTuple[] = forced.length ? forced.concat(specPools[c]) : specPools[c];
      this.fullCat[c] = combined;
      this.catMap[c] = combined.slice(0, SPEC_CAP[c]!);
    }

    // cat=5（meta）仅保留 CURATED 中精选分类
    for (const c of Object.keys(this.catMap)) {
      if (!(c in this.fullCat)) {
        this.fullCat[c] = this.catMap[c]!.slice();
      }
    }
  }

  ensureTagIndex(): Map<string, TagRecord> {
    if (this.tagIndexReady) return this.matchMap;
    this.tagIndexReady = true;
    const map = new Map<string, TagRecord>();

    const add = (en: string, zh: string, cat: DanbooruCategory = 0, pc = 0, zhRaw: string | null = null): void => {
      const k = tagKey(en);
      if (map.has(k)) return;
      map.set(k, {
        en,
        zh: CURATED_ZH_BY_KEY.get(k) ?? (zh || en),
        zhRaw,
        cat,
        pc
      });
    };

    for (let i = 0; i < this.fullTags.length; i++) {
      const [en, zh, cat, pc] = this.fullTags[i]!;
      add(en, zh, cat, pc, zh);
    }
    for (const [en, zh] of Object.entries(CURATED_ZH)) {
      add(en, zh);
    }
    for (const list of Object.values(CURATED)) {
      for (const en of list) {
        add(en, CURATED_ZH[en] ?? en);
      }
    }
    this.matchMap = map;
    return map;
  }

  ensureZhIndex(): { zhMatchMap: Map<string, TagRecord[]>; punctuationAliases: Map<string, string[]> } {
    if (this.zhIndexReady) {
      return { zhMatchMap: this.zhMatchMap, punctuationAliases: this.punctuationAliases };
    }
    this.ensureTagIndex();
    this.zhIndexReady = true;
    const zhMap = new Map<string, TagRecord[]>();
    const punctSets = new Map<string, Set<string>>();

    const addZhAlias = (label: string, item: TagRecord): void => {
      const k = textKey(label);
      if (!k) return;
      let list = zhMap.get(k);
      if (!list) {
        list = [];
        zhMap.set(k, list);
      }
      if (!list.includes(item)) list.push(item);
    };

    this.matchMap.forEach(item => {
      addZhAlias(item.zhRaw ? item.zhRaw : item.zh, item);
      if (item.zhRaw && item.zh !== item.zhRaw) {
        addZhAlias(item.zh, item);
      }
    });

    const rank = (a: TagRecord, b: TagRecord): number =>
      b.pc - a.pc || (tagKey(a.en) < tagKey(b.en) ? -1 : tagKey(a.en) > tagKey(b.en) ? 1 : 0);

    zhMap.forEach(list => {
      if (list.length > 1) list.sort(rank);
    });

    const addPunctuation = (label: string): void => {
      if (!/[,，;；\n]/.test(label)) return;
      const k = textKey(label);
      const first = k[0];
      if (!first) return;
      let set = punctSets.get(first);
      if (!set) {
        set = new Set<string>();
        punctSets.set(first, set);
      }
      set.add(k);
    };

    zhMap.forEach((_, label) => addPunctuation(label));
    this.matchMap.forEach(item => addPunctuation(item.en.replace(/_/g, ' ')));

    const punctMap = new Map<string, string[]>();
    punctSets.forEach((labels, first) => {
      punctMap.set(first, [...labels].sort((a, b) => b.length - a.length || (a < b ? -1 : 1)));
    });

    this.zhMatchMap = zhMap;
    this.punctuationAliases = punctMap;
    return { zhMatchMap: zhMap, punctuationAliases: punctMap };
  }

  labelFor(en: string, fallback?: string | null): string {
    const k = tagKey(en);
    const patch = CURATED_ZH[en] ?? CURATED_ZH_BY_KEY.get(k);
    if (patch) return patch;
    if (this.tagIndexReady) {
      const item = this.matchMap.get(k);
      if (item) return item.zh;
    }
    if (fallback && fallback.trim()) return fallback;
    return this.ensureTagIndex().get(k)?.zh ?? en;
  }

  resolveTag(text: string, preferredKeys?: ReadonlySet<string>): TagRecord | null {
    const { zhMatchMap } = this.ensureZhIndex();
    const plain = unescapePromptLabel(text);
    const byEn = this.matchMap.get(tagKey(plain));
    if (byEn) return byEn;

    const candidates = zhMatchMap.get(textKey(plain));
    if (!candidates || candidates.length === 0) return null;
    if (preferredKeys && preferredKeys.size > 0) {
      const preferred = candidates.find(item => preferredKeys.has(tagKey(item.en)));
      if (preferred) return preferred;
    }
    return candidates[0] ?? null;
  }

  /**
   * 排序整理用分类判定（与 buildCats 保持严格一致）：
   * 1. 人工精选 CURATED 优先
   * 2. FORCE_CAT 强制修正
   * 3. 专名分类号（cat 1/3/4）直接归画师/版权/角色，不被 AUTO 关键词误抓
   * 4. cat === 0 且未命中 AUTO_SKIP / 括号过滤时，才跑 AUTO_RE
   */
  sorterCategoryOf(en: string): string {
    const k = tagKey(en);
    const curated = SORTER_CURATED_CAT.get(k);
    if (curated) return curated;

    const forced = FORCE_CAT[en] ?? FORCE_CAT_BY_KEY.get(k);
    if (forced) return forced;

    const item = this.ensureTagIndex().get(k);
    if (item) {
      if (item.cat === 4) return '角色';
      if (item.cat === 1) return '画师';
      if (item.cat === 3) return '版权/作品';
      if (item.cat === 5) return '其他';
    }

    const rawName = item ? item.en : en;
    if (/[(!]/.test(rawName) || AUTO_SKIP.has(rawName) || AUTO_SKIP_BY_KEY.has(k)) {
      return '其他';
    }

    const sp = rawName.replace(/_/g, ' ');
    for (const c of Object.keys(AUTO)) {
      const ex = AUTO_EXCLUDE[c];
      if (ex && (ex.test(rawName) || ex.test(sp))) continue;
      if (AUTO_RE[c]!.test(sp)) return c;
    }
    return '其他';
  }

  getCategoryItems(cat: string, sub: string, full: boolean): readonly CatEntry[] {
    if (cat === ALL_CATEGORY_ID) return this.allTags;
    const base = full ? (this.fullCat[cat] ?? []) : (this.catMap[cat] ?? []);
    const subRe = SUBS_RE[cat]?.[sub] ?? null;
    if (!subRe) return base;
    return base.filter(t => subRe.test(entryEn(t).replace(/_/g, ' ')));
  }

  getCategoryTotalCount(cat: string): number {
    if (cat === ALL_CATEGORY_ID) return this.allTags.length;
    return (this.fullCat[cat] ?? this.catMap[cat] ?? []).length;
  }

  private ensureSearchIndex(): SearchIndexItem[] {
    if (this.searchIndexReady) return this.searchIndex;
    this.ensureTagIndex();
    this.searchIndexReady = true;
    const arr = new Array<SearchIndexItem>(this.matchMap.size);
    let i = 0;
    this.matchMap.forEach(item => {
      const enKey = tagKey(item.en);
      const zhKey = searchKey(item.zh);
      const zhRawKey = searchKey(item.zhRaw ?? '');
      arr[i++] = {
        en: item.en,
        zh: item.zh,
        enKey,
        zhKey,
        zhRawKey,
        search: `${enKey}\0${zhKey}\0${zhRawKey}`
      };
    });
    this.searchIndex = arr;
    return arr;
  }

  /** 主线程搜索（也是 Web Worker 不可用时的自动降级实现） */
  search(query: string, limit = 60): SearchHit[] {
    const q = searchKey(query);
    if (!q) return [];
    const idx = this.ensureSearchIndex();
    const exact: SearchHit[] = [];
    const prefix: SearchHit[] = [];
    const sub: SearchHit[] = [];

    for (let i = 0; i < idx.length; i++) {
      const item = idx[i]!;
      if (!item.search.includes(q)) continue;
      if (item.enKey === q || item.zhKey === q || item.zhRawKey === q) {
        exact.push({ en: item.en, zh: item.zh, enKey: item.enKey });
      } else if (item.enKey.startsWith(q) || item.zhKey.startsWith(q) || item.zhRawKey.startsWith(q)) {
        if (exact.length + prefix.length < limit) {
          prefix.push({ en: item.en, zh: item.zh, enKey: item.enKey });
        }
      } else if (sub.length < limit) {
        sub.push({ en: item.en, zh: item.zh, enKey: item.enKey });
      }
      if (exact.length >= limit) break;
    }

    return exact.concat(prefix, sub).slice(0, limit);
  }
}
