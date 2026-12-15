import type { OutputLanguage, PromptEntry, Side, StoreChangeSource } from '../types';
import { isDefaultNeg, TagCatalog } from './catalog';
import { escapePromptLabel, parsePromptEntries, tagKey } from './parser';

export type StoreListener = (source: StoreChangeSource) => void;

/**
 * 提示词状态仓库：
 * - 正面 / 负面分设独立 Map，彻底消除跨侧重名互相覆盖或静默删除 Bug
 * - 所有变更携带 StoreChangeSource，便于 UI 区分是否应回写正在编辑的 textarea
 */
export class PromptStore {
  private readonly catalog: TagCatalog;
  private sides: Record<Side, Map<string, PromptEntry>> = {
    pos: new Map(),
    neg: new Map()
  };
  private outputLanguage: OutputLanguage = 'en';
  private lastFormatted: Record<Side, string> = { pos: '', neg: '' };
  private listeners = new Set<StoreListener>();

  constructor(catalog: TagCatalog) {
    this.catalog = catalog;
  }

  subscribe(fn: StoreListener): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  private emit(source: StoreChangeSource): void {
    this.updateFormattedCache();
    this.listeners.forEach(fn => fn(source));
  }

  getLanguage(): OutputLanguage {
    return this.outputLanguage;
  }

  toggleLanguage(): OutputLanguage {
    this.outputLanguage = this.outputLanguage === 'zh' ? 'en' : 'zh';
    this.emit('external');
    return this.outputLanguage;
  }

  getSideMap(side: Side): ReadonlyMap<string, PromptEntry> {
    return this.sides[side];
  }

  getEntries(side: Side): PromptEntry[] {
    return [...this.sides[side].values()];
  }

  getTotalCount(): number {
    return this.sides.pos.size + this.sides.neg.size;
  }

  /** 查询标签在正负两侧的选中状态（若双侧都存在，按正面优先返回，用于标签库高亮） */
  getTagState(key: string): Side | null {
    if (this.sides.pos.has(key)) return 'pos';
    if (this.sides.neg.has(key)) return 'neg';
    return null;
  }

  hasInSide(side: Side, key: string): boolean {
    return this.sides[side].has(key);
  }

  /** 格式化单条提示词：已知标签与未识别 raw 标签均转义括号，保证往返无损 */
  formatEntry(entry: PromptEntry): string {
    const label =
      entry.kind === 'raw'
        ? entry.text
        : this.outputLanguage === 'zh'
          ? this.catalog.labelFor(entry.en, entry.zh)
          : entry.en.replace(/_/g, ' ');
    const escaped = escapePromptLabel(label);
    return entry.weight !== null && entry.weight !== 1 ? `(${escaped}:${entry.weight})` : escaped;
  }

  getFormatted(side: Side): string {
    return this.lastFormatted[side];
  }

  private updateFormattedCache(): void {
    this.lastFormatted = {
      pos: this.getEntries('pos').map(e => this.formatEntry(e)).join(', '),
      neg: this.getEntries('neg').map(e => this.formatEntry(e)).join(', ')
    };
  }

  /** 在标签库或全局搜索中点选标签：已选则取消，未选则按默认正负归属加入 */
  toggleKnownTag(en: string, zh?: string): void {
    const k = tagKey(en);
    if (this.sides.pos.has(k) || this.sides.neg.has(k)) {
      this.sides.pos.delete(k);
      this.sides.neg.delete(k);
    } else {
      const side: Side = isDefaultNeg(en) ? 'neg' : 'pos';
      this.sides[side].set(k, {
        kind: 'known',
        key: k,
        en,
        zh: this.catalog.labelFor(en, zh),
        side,
        weight: null
      });
    }
    this.emit('external');
  }

  removeEntry(side: Side, key: string): void {
    if (this.sides[side].delete(key)) {
      this.emit('external');
    }
  }

  /** 将标签从当前侧翻转到另一侧；若目标侧已有同 key 标签则更新其数据，不丢失 */
  flipSide(fromSide: Side, key: string): boolean {
    const entry = this.sides[fromSide].get(key);
    if (!entry) return false;
    const toSide: Side = fromSide === 'pos' ? 'neg' : 'pos';
    this.sides[fromSide].delete(key);
    this.sides[toSide].set(key, { ...entry, side: toSide });
    this.emit('external');
    return true;
  }

  setWeight(side: Side, key: string, weight: number | null): void {
    const entry = this.sides[side].get(key);
    if (!entry) return;
    const normalized = weight === 1 ? null : weight;
    if (entry.weight === normalized) return;
    entry.weight = normalized;
    this.emit('external');
  }

  reorderSide(side: Side, orderedKeys: readonly string[]): void {
    const current = this.sides[side];
    if (current.size === 0) return;
    const next = new Map<string, PromptEntry>();
    for (const k of orderedKeys) {
      const entry = current.get(k);
      if (entry && !next.has(k)) next.set(k, entry);
    }
    current.forEach((entry, k) => {
      if (!next.has(k)) next.set(k, entry);
    });
    this.sides[side] = next;
    this.emit('external');
  }

  /** 由排序弹窗写回单侧完整列表（仅影响该侧，绝不波及另一侧） */
  applySideEntries(side: Side, entries: readonly PromptEntry[]): void {
    const next = new Map<string, PromptEntry>();
    for (const entry of entries) {
      next.set(entry.key, { ...entry, side });
    }
    this.sides[side] = next;
    this.emit('external');
  }

  /** 从文本框回填解析，仅更新该侧，不删除另一侧同名标签 */
  syncFromText(text: string, side: Side, isBlur: boolean): void {
    if (text === this.lastFormatted[side]) return;
    const { punctuationAliases } = this.catalog.ensureZhIndex();
    const preferred = new Set<string>(this.sides[side].keys());
    const entries = parsePromptEntries(
      text,
      side,
      label => this.catalog.resolveTag(label, preferred),
      punctuationAliases
    );
    const next = new Map<string, PromptEntry>();
    for (const item of entries) {
      next.set(item.key, item);
    }
    this.sides[side] = next;
    const source: StoreChangeSource = isBlur
      ? side === 'pos'
        ? 'textarea-blur-pos'
        : 'textarea-blur-neg'
      : side === 'pos'
        ? 'textarea-input-pos'
        : 'textarea-input-neg';
    this.emit(source);
  }

  clearUnmatched(side: Side): number {
    const map = this.sides[side];
    let removed = 0;
    for (const [k, entry] of map) {
      if (entry.kind === 'raw') {
        map.delete(k);
        removed++;
      }
    }
    if (removed > 0) this.emit('external');
    return removed;
  }

  resetWeights(side: Side): number {
    let count = 0;
    this.sides[side].forEach(entry => {
      if (entry.weight !== null && entry.weight !== 1) {
        entry.weight = null;
        count++;
      }
    });
    if (count > 0) this.emit('external');
    return count;
  }
}
