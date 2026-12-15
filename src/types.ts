/** Danbooru 官方标签分类号（官方枚举跳过 2） */
export type DanbooruCategory = 0 | 1 | 3 | 4 | 5;

/** 构建期解码后的紧凑原始行：[英文名, 中文名, 分类号, 热度] */
export type TagTuple = readonly [en: string, zh: string, cat: DanbooruCategory, postCount: number];

/** 提示词区域：正面 / 负面 */
export type Side = 'pos' | 'neg';

/** 输出语言 */
export type OutputLanguage = 'en' | 'zh';

/** 分类面板中展示的标签条目（可能是原始元组引用或整理后的对象） */
export interface DisplayTag {
  readonly en: string;
  readonly zh: string;
  readonly pc: number;
}

/** 统一标签索引记录 */
export interface TagRecord {
  readonly en: string;
  readonly zh: string;
  readonly zhRaw: string | null;
  readonly cat: DanbooruCategory;
  readonly pc: number;
}

/** 搜索结果条目 */
export interface SearchHit {
  readonly en: string;
  readonly zh: string;
  readonly enKey: string;
}

/** 已知数据库标签的选中条目 */
export interface KnownPromptEntry {
  readonly kind: 'known';
  readonly key: string;
  readonly en: string;
  readonly zh: string;
  side: Side;
  weight: number | null;
}

/** 未识别自由文本的选中条目 */
export interface RawPromptEntry {
  readonly kind: 'raw';
  readonly key: string;
  readonly text: string;
  side: Side;
  weight: number | null;
}

/** 判别联合类型：彻底取代旧代码中散落各处的 `s.raw || !s.zh` 判断 */
export type PromptEntry = KnownPromptEntry | RawPromptEntry;

/** 排序弹窗中的分组 */
export interface SorterGroup {
  id: string;
  name: string;
  fixed?: boolean;
  keys: string[];
}

/** 排序弹窗的撤销快照 */
export interface SorterSnapshot {
  groups: SorterGroup[];
  items: Map<string, PromptEntry>;
}

/** 提示词变动来源（用于区分是否需要覆写正在编辑的 textarea） */
export type StoreChangeSource =
  | 'external'
  | 'textarea-input-pos'
  | 'textarea-input-neg'
  | 'textarea-blur-pos'
  | 'textarea-blur-neg';
