import type { PromptEntry, Side, SorterGroup, SorterSnapshot } from '../types';
import type { TagCatalog } from '../core/catalog';
import { SORTER_CATS } from '../core/rules';
import { tagKey } from '../core/parser';
import type { PromptStore } from '../core/store';
import { byId, escHtml, type ToastController } from './dom';
import { runFlipAnimation } from './flip';
import type { WeightPopover } from './weight-popover';

interface SorterSession {
  side: Side;
  items: Map<string, PromptEntry>;
  groups: SorterGroup[];
  history: SorterSnapshot[];
  drag: HTMLSpanElement | null;
}

interface PendingDrag {
  chip: HTMLSpanElement;
  pointerId: number;
  startX: number;
  startY: number;
  offsetX: number;
  offsetY: number;
}

interface ActiveDrag {
  chip: HTMLSpanElement;
  ghost: HTMLSpanElement;
  pointerId: number;
  offsetX: number;
  offsetY: number;
  clientX: number;
  clientY: number;
  preSnapshot: SorterSnapshot;
  preSig: string;
}

const DRAG_THRESHOLD_PX = 5;
const AUTO_SCROLL_EDGE_PX = 64;
const AUTO_SCROLL_MAX_SPEED = 780;

export class SorterModal {
  private readonly catalog: TagCatalog;
  private readonly store: PromptStore;
  private readonly toast: ToastController;
  private readonly weightPopover: WeightPopover;

  private readonly mask = byId<HTMLDivElement>('sorterMask');
  private readonly body = byId<HTMLDivElement>('sorterBody');
  private readonly preview = byId<HTMLDivElement>('sorterPreview');
  private readonly stat = byId<HTMLSpanElement>('sorterStat');
  private readonly undoBtn = byId<HTMLButtonElement>('sorterUndo');
  private readonly sideEl = byId<HTMLSpanElement>('sorterSide');

  private session: SorterSession | null = null;
  private seq = 0;
  private renamePreSnapshot: SorterSnapshot | null = null;
  private renamePreValue = '';
  private pendingDrag: PendingDrag | null = null;
  private activeDrag: ActiveDrag | null = null;
  private autoScrollRaf: number | null = null;
  private autoScrollLastTime = 0;
  private dragOverLane: HTMLElement | null = null;

  constructor(catalog: TagCatalog, store: PromptStore, toast: ToastController, weightPopover: WeightPopover) {
    this.catalog = catalog;
    this.store = store;
    this.toast = toast;
    this.weightPopover = weightPopover;

    this.bindStaticButtons();
    this.bindBodyEvents();
  }

  get isOpen(): boolean {
    return this.mask.classList.contains('open');
  }

  private bindStaticButtons(): void {
    this.mask.addEventListener('click', e => {
      if (e.target === this.mask) this.close();
    });
    byId<HTMLButtonElement>('closeSorterBtn').addEventListener('click', () => this.close());
    byId<HTMLButtonElement>('cancelSorterBtn').addEventListener('click', () => this.close());
    byId<HTMLButtonElement>('applySorterBtn').addEventListener('click', () => this.apply());
    byId<HTMLButtonElement>('sorterAutoGroupBtn').addEventListener('click', () => this.autoGroup());
    byId<HTMLButtonElement>('sorterAddGroupBtn').addEventListener('click', () => this.addGroup());
    byId<HTMLButtonElement>('sorterMergeGroupsBtn').addEventListener('click', () => this.mergeGroups());
    byId<HTMLButtonElement>('sorterResetWeightsBtn').addEventListener('click', () => this.resetWeights());
    this.undoBtn.addEventListener('click', () => this.undo());
  }

  private nextId(): string {
    return `g${++this.seq}`;
  }

  private fixedGroup(): SorterGroup | undefined {
    return this.session?.groups.find(g => g.fixed);
  }

  private takeSnapshot(): SorterSnapshot {
    const s = this.session!;
    return {
      groups: s.groups.map(g => ({ id: g.id, name: g.name, fixed: !!g.fixed, keys: g.keys.slice() })),
      items: new Map([...s.items].map(([k, item]) => [k, { ...item }]))
    };
  }

  private pushSnapshot(snap: SorterSnapshot): void {
    if (!this.session) return;
    this.session.history.push(snap);
    if (this.session.history.length > 30) this.session.history.shift();
  }

  private pushHistory(): void {
    if (!this.session) return;
    this.pushSnapshot(this.takeSnapshot());
  }

  private layoutSignature(): string {
    if (!this.session) return '';
    return this.session.groups.map(g => `${g.id}:${g.keys.join(',')}`).join('|');
  }

  private flatKeys(): string[] {
    return this.session ? this.session.groups.flatMap(g => g.keys) : [];
  }

  private currentKeys(): string[] {
    if (!this.session) return [];
    if (this.session.drag && this.session.drag.isConnected) {
      const out: string[] = [];
      this.body.querySelectorAll<HTMLElement>('.s-lane-chips').forEach(lane => {
        lane.querySelectorAll<HTMLElement>('.s-chip').forEach(c => {
          if (c.dataset.key) out.push(c.dataset.key);
        });
      });
      return out;
    }
    return this.flatKeys();
  }

  private textOf(key: string): string {
    const item = this.session?.items.get(key);
    if (!item) return key.replace(/^raw:/, '');
    return this.store.formatEntry(item);
  }

  private updateMeta(): void {
    if (!this.session) return;
    const keys = this.currentKeys();
    this.sideEl.textContent = `${this.session.side === 'pos' ? '正面' : '负面'} · ${keys.length} 个`;
    this.preview.textContent = keys.length ? keys.map(k => this.textOf(k)).join(', ') : '（当前没有标签）';
    const groups = this.session.groups.filter(g => !g.fixed).length;
    this.stat.textContent = `${keys.length} 个标签 · ${groups ? `${groups} 个分组 + 未分组` : '未分组'}`;
    this.undoBtn.disabled = this.session.history.length === 0;
  }

  open(side: Side): void {
    this.cleanupDrag();
    const items = new Map<string, PromptEntry>();
    for (const entry of this.store.getEntries(side)) {
      items.set(entry.key, { ...entry });
    }
    this.session = {
      side,
      items,
      groups: [{ id: 'unassigned', name: '未分组', fixed: true, keys: [...items.keys()] }],
      history: [],
      drag: null
    };
    this.mask.classList.add('open');
    this.body.scrollTop = 0;
    this.render();
  }

  close(): void {
    this.cleanupDrag();
    this.weightPopover.close();
    this.mask.classList.remove('open');
    this.session = null;
  }

  private render(): void {
    const s = this.session;
    if (!s) return;
    const scroll = this.body.scrollTop || 0;
    this.body.innerHTML = s.groups
      .map((g, gi) => {
        const chips = g.keys
          .map(k => {
            const item = s.items.get(k);
            if (!item) return '';
            const isRaw = item.kind === 'raw';
            const zh = isRaw ? item.text : this.catalog.labelFor(item.en, item.zh);
            const en = isRaw ? item.text : item.en.replace(/_/g, ' ');
            const showEn = !isRaw && en.toLowerCase() !== zh.toLowerCase();
            const wBadge =
              item.weight !== null && item.weight !== 1
                ? `<span class="w" title="权重 ${item.weight}">${item.weight}</span>`
                : '';
            const title = isRaw ? '未识别，保留原文；双击改文本，右键设权重' : '双击改文本，右键设权重';
            return (
              `<span class="s-chip ${item.side}${isRaw ? ' raw' : ''}" data-key="${escHtml(k)}" title="${title}">` +
              `<span class="s-zh">${escHtml(zh)}</span>` +
              (showEn ? `<span class="s-en">${escHtml(en)}</span>` : '') +
              `${wBadge}` +
              `<span class="s-ops">` +
              `<button class="s-chip-btn" data-act="edit" title="编辑标签文本（双击）">✎</button>` +
              `<button class="s-chip-btn danger" data-act="del" title="删除该标签（应用后生效）">×</button>` +
              `</span></span>`
            );
          })
          .join('');

        const head = g.fixed
          ? `<span class="s-fixed">${escHtml(g.name)}</span>`
          : `<input class="s-lane-name" value="${escHtml(g.name)}" maxlength="24" spellcheck="false" aria-label="分组名称">`;
        const acts = g.fixed
          ? ''
          : `<span class="s-acts">` +
            `<button class="s-lane-btn" data-act="up" title="上移分组"${gi === 0 ? ' disabled' : ''}>↑</button>` +
            `<button class="s-lane-btn" data-act="down" title="下移分组"${gi === s.groups.length - 2 ? ' disabled' : ''}>↓</button>` +
            `<button class="s-lane-btn danger" data-act="del" title="删除分组及组内全部标签（可撤销）">×</button>` +
            `</span>`;

        return (
          `<div class="s-lane" data-gid="${escHtml(g.id)}">` +
          `<div class="s-lane-head">${head}<span class="s-count">${g.keys.length}</span>${acts}</div>` +
          `<div class="s-lane-chips">${chips || '<span class="s-empty">拖标签到这里</span>'}</div>` +
          `</div>`
        );
      })
      .join('');
    this.body.scrollTop = scroll;
    this.updateMeta();
  }

  private autoGroup(): void {
    const s = this.session;
    if (!s) return;
    if (s.items.size === 0) {
      this.toast.flash('当前这一侧还没有标签');
      return;
    }
    this.pushHistory();
    const buckets = new Map<string, string[]>();
    for (const k of this.flatKeys()) {
      const item = s.items.get(k);
      if (!item) continue;
      const cat = item.kind === 'raw' ? '其他' : this.catalog.sorterCategoryOf(item.en);
      let list = buckets.get(cat);
      if (!list) {
        list = [];
        buckets.set(cat, list);
      }
      list.push(k);
    }
    const other = (buckets.get('其他') ?? []).slice();
    const lanes: SorterGroup[] = [];
    for (const c of SORTER_CATS) {
      const keys = buckets.get(c);
      if (keys && keys.length > 0) lanes.push({ id: this.nextId(), name: c, keys: keys.slice() });
    }
    buckets.forEach((keys, c) => {
      if (c !== '其他' && !SORTER_CATS.includes(c)) other.push(...keys);
    });
    lanes.push({ id: 'unassigned', name: '未分组', fixed: true, keys: other });
    s.groups = lanes;
    this.render();
  }

  private addGroup(): void {
    const s = this.session;
    if (!s) return;
    this.pushHistory();
    const g: SorterGroup = { id: this.nextId(), name: `分组 ${s.groups.length}`, keys: [] };
    s.groups.splice(Math.max(0, s.groups.length - 1), 0, g);
    this.render();
    const inp = this.body.querySelector<HTMLInputElement>(`.s-lane[data-gid="${g.id}"] .s-lane-name`);
    if (inp) {
      inp.focus();
      inp.select();
      inp.scrollIntoView({ block: 'nearest' });
    }
  }

  private deleteGroup(gid: string): void {
    const s = this.session;
    if (!s) return;
    const g = s.groups.find(x => x.id === gid);
    if (!g || g.fixed) return;
    this.pushHistory();
    const deletedCount = g.keys.length;
    for (const k of g.keys) {
      s.items.delete(k);
    }
    s.groups = s.groups.filter(x => x !== g);
    this.render();
    if (deletedCount > 0) {
      this.toast.flash(`✓ 已删除分组「${g.name}」及 ${deletedCount} 个标签（可撤销）`);
    }
  }

  private moveGroup(gid: string, dir: -1 | 1): void {
    const s = this.session;
    if (!s) return;
    const i = s.groups.findIndex(g => g.id === gid);
    const g = s.groups[i];
    if (!g || g.fixed) return;
    const j = i + dir;
    if (j < 0 || j >= s.groups.length - 1) return;
    this.pushHistory();
    s.groups.splice(i, 1);
    s.groups.splice(j, 0, g);
    this.render();
  }

  private mergeGroups(): void {
    const s = this.session;
    if (!s) return;
    this.pushHistory();
    s.groups = [{ id: 'unassigned', name: '未分组', fixed: true, keys: this.flatKeys() }];
    this.render();
  }

  private resetWeights(): void {
    const s = this.session;
    if (!s) return;
    let count = 0;
    s.items.forEach(item => {
      if (item.weight !== null && item.weight !== 1) count++;
    });
    if (count === 0) {
      this.toast.flash('✓ 当前窗口没有自定义权重');
      return;
    }
    this.pushHistory();
    s.items.forEach(item => {
      if (item.weight !== null && item.weight !== 1) item.weight = null;
    });
    this.render();
    this.toast.flash(`✓ 已重置 ${count} 个标签的权重（应用后生效）`);
  }

  private undo(): void {
    const s = this.session;
    if (!s || s.history.length === 0) return;
    const prev = s.history.pop()!;
    s.groups = prev.groups;
    s.items = prev.items;
    this.render();
  }

  private syncFromDom(): void {
    const s = this.session;
    if (!s) return;
    const seen = new Set<string>();
    for (const g of s.groups) {
      const lane = this.body.querySelector<HTMLElement>(`.s-lane[data-gid="${g.id}"] .s-lane-chips`);
      const keys: string[] = [];
      if (lane) {
        lane.querySelectorAll<HTMLElement>('.s-chip').forEach(c => {
          const k = c.dataset.key;
          if (!k || seen.has(k) || !s.items.has(k)) return;
          seen.add(k);
          keys.push(k);
        });
      }
      g.keys = keys;
    }
    s.items.forEach((_, k) => {
      if (!seen.has(k)) {
        this.fixedGroup()?.keys.push(k);
      }
    });
  }

  private moveChip(
    chip: HTMLSpanElement,
    container: HTMLElement,
    target: HTMLSpanElement | null,
    before: boolean
  ): void {
    if (!this.session) return;
    if (container === chip.parentElement) {
      const unchanged = target
        ? before
          ? target.previousElementSibling === chip
          : target.nextElementSibling === chip
        : container.lastElementChild === chip;
      if (unchanged) return;
    }
    const prevContainer = chip.parentElement;
    const allChips = [...this.body.querySelectorAll<HTMLSpanElement>('.s-chip')].filter(x => x !== chip);
    const rects = new Map<HTMLElement, DOMRect>();
    allChips.forEach(x => rects.set(x, x.getBoundingClientRect()));
    container.querySelectorAll('.s-empty').forEach(x => x.remove());
    if (target) {
      if (before) target.before(chip);
      else target.after(chip);
    } else {
      container.appendChild(chip);
    }
    if (prevContainer && prevContainer !== container) {
      this.updateLaneCount(prevContainer);
      this.updateLaneCount(container);
    }
    runFlipAnimation(allChips, rects, this.body, '.15s');
    this.updateMeta();
  }

  private updateLaneCount(laneChips: HTMLElement): void {
    const lane = laneChips.closest<HTMLElement>('.s-lane');
    const countEl = lane?.querySelector<HTMLElement>('.s-count');
    if (countEl) {
      countEl.textContent = String(laneChips.querySelectorAll('.s-chip').length);
    }
  }

  private apply(): void {
    const s = this.session;
    if (!s) return;
    const side = s.side;
    this.syncFromDom();
    const orderedEntries: PromptEntry[] = [];
    for (const k of this.flatKeys()) {
      const item = s.items.get(k);
      if (item) orderedEntries.push(item);
    }
    // 修复：仅写回当前侧，绝不因另一侧同名键覆盖丢失当前侧数据
    this.store.applySideEntries(side, orderedEntries);
    this.close();
    this.toast.flash(`✓ 已写回 ${orderedEntries.length} 个${side === 'pos' ? '正面' : '负面'}标签`);
  }

  private editChip(key: string): void {
    const s = this.session;
    if (!s) return;
    const item = s.items.get(key);
    const chip = [...this.body.querySelectorAll<HTMLSpanElement>('.s-chip')].find(c => c.dataset.key === key);
    if (!item || !chip || chip.classList.contains('editing')) return;

    const oldVal = item.kind === 'raw' ? item.text : item.en;
    chip.classList.add('editing');
    chip.innerHTML = '';

    const inp = document.createElement('input');
    inp.className = 's-edit-input';
    inp.value = oldVal;
    inp.spellcheck = false;
    chip.appendChild(inp);
    inp.focus();
    inp.select();

    let done = false;
    let composing = false;

    const finish = (commit: boolean): void => {
      if (done) return;
      done = true;
      const val = inp.value.trim();
      if (commit && val && val !== oldVal) this.renameChip(key, val);
      else this.render();
    };

    inp.addEventListener('compositionstart', () => {
      composing = true;
    });
    inp.addEventListener('compositionend', () => {
      composing = false;
    });
    inp.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && !composing && !e.isComposing) {
        e.preventDefault();
        finish(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });
    inp.addEventListener('blur', () => finish(true));
    inp.addEventListener('click', e => e.stopPropagation());
  }

  private renameChip(oldKey: string, text: string): void {
    const s = this.session;
    if (!s) return;
    const old = s.items.get(oldKey);
    if (!old) return;

    const hit = this.catalog.resolveTag(text, new Set(s.items.keys()));
    const entry: PromptEntry = hit
      ? { kind: 'known', key: tagKey(hit.en), en: hit.en, zh: hit.zh, side: old.side, weight: old.weight }
      : { kind: 'raw', key: `raw:${text}`, text, side: old.side, weight: old.weight };

    if (entry.key === oldKey) {
      this.render();
      return;
    }
    if (s.items.has(entry.key)) {
      this.toast.flash('✗ 已有同名标签', true);
      this.render();
      return;
    }
    this.pushHistory();
    s.items.delete(oldKey);
    s.items.set(entry.key, entry);
    for (const g of s.groups) {
      g.keys = g.keys.map(k => (k === oldKey ? entry.key : k));
    }
    this.render();
  }

  private deleteChip(key: string): void {
    const s = this.session;
    if (!s || !s.items.has(key)) return;
    this.pushHistory();
    s.items.delete(key);
    for (const g of s.groups) {
      const idx = g.keys.indexOf(key);
      if (idx >= 0) g.keys.splice(idx, 1);
    }
    this.render();
  }

  private bindBodyEvents(): void {
    this.body.addEventListener('click', e => {
      if (!this.session || !(e.target instanceof Element)) return;
      const op = e.target.closest<HTMLButtonElement>('.s-chip-btn');
      if (op) {
        e.preventDefault();
        e.stopPropagation();
        const chip = op.closest<HTMLElement>('.s-chip');
        const key = chip?.dataset.key;
        if (!key) return;
        if (op.dataset.act === 'edit') this.editChip(key);
        else if (op.dataset.act === 'del') this.deleteChip(key);
        return;
      }
      const btn = e.target.closest<HTMLButtonElement>('.s-lane-btn');
      if (!btn) return;
      const lane = btn.closest<HTMLElement>('.s-lane');
      const gid = lane?.dataset.gid;
      if (!gid) return;
      if (btn.dataset.act === 'up') this.moveGroup(gid, -1);
      else if (btn.dataset.act === 'down') this.moveGroup(gid, 1);
      else if (btn.dataset.act === 'del') this.deleteGroup(gid);
    });

    this.body.addEventListener('dblclick', e => {
      if (!this.session || !(e.target instanceof Element) || e.target.closest('.s-chip-btn')) return;
      const chip = e.target.closest<HTMLElement>('.s-chip');
      if (chip?.dataset.key) this.editChip(chip.dataset.key);
    });

    // 修复：允许在排序弹窗中右键编辑 raw 标签的权重
    this.body.addEventListener('contextmenu', e => {
      if (!this.session || !(e.target instanceof Element)) return;
      const chip = e.target.closest<HTMLElement>('.s-chip');
      const key = chip?.dataset.key;
      if (!chip || !key) return;
      const item = this.session.items.get(key);
      if (!item) return;
      e.preventDefault();
      this.weightPopover.open(chip, {
        initialWeight: item.weight,
        onApply: nextWeight => {
          this.pushHistory();
          item.weight = nextWeight;
          this.render();
        }
      });
    });

    // 修复：修改分组名称记入撤销栈（聚焦时记录快照，失焦且名称变更时入栈）
    this.body.addEventListener('focusin', e => {
      if (!this.session || !(e.target instanceof HTMLInputElement)) return;
      if (!e.target.classList.contains('s-lane-name')) return;
      this.renamePreSnapshot = this.takeSnapshot();
      this.renamePreValue = e.target.value;
    });

    this.body.addEventListener('input', e => {
      if (!this.session || !(e.target instanceof HTMLInputElement)) return;
      if (!e.target.classList.contains('s-lane-name')) return;
      const lane = e.target.closest<HTMLElement>('.s-lane');
      const g = lane ? this.session.groups.find(x => x.id === lane.dataset.gid) : undefined;
      if (g) g.name = e.target.value;
    });

    this.body.addEventListener('focusout', e => {
      if (!this.session || !(e.target instanceof HTMLInputElement)) return;
      if (!e.target.classList.contains('s-lane-name')) return;
      if (this.renamePreSnapshot && e.target.value !== this.renamePreValue) {
        this.pushSnapshot(this.renamePreSnapshot);
        this.updateMeta();
      }
      this.renamePreSnapshot = null;
      this.renamePreValue = '';
    });

    this.body.addEventListener('keydown', e => {
      if (e.key === 'Enter' && e.target instanceof HTMLInputElement && e.target.classList.contains('s-lane-name')) {
        e.preventDefault();
        e.target.blur();
      }
    });

    this.body.addEventListener('pointerdown', e => {
      if (!this.session || e.button !== 0 || !(e.target instanceof Element)) return;
      if (e.target.closest('.s-chip-btn,.s-edit-input')) return;
      const chip = e.target.closest<HTMLSpanElement>('.s-chip');
      if (!chip || chip.classList.contains('editing')) return;
      this.cleanupDrag();
      const rect = chip.getBoundingClientRect();
      this.pendingDrag = {
        chip,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        offsetX: e.clientX - rect.left,
        offsetY: e.clientY - rect.top
      };
      window.addEventListener('pointermove', this.onWindowPointerMove);
      window.addEventListener('pointerup', this.onWindowPointerUp);
      window.addEventListener('pointercancel', this.onWindowPointerCancel);
      window.addEventListener('blur', this.onWindowBlur);
    });

    this.body.addEventListener('scroll', () => {
      if (!this.activeDrag) return;
      this.updateDragTarget(this.activeDrag.clientX, this.activeDrag.clientY);
    });
  }

  private readonly onWindowPointerMove = (e: PointerEvent): void => {
    if (this.pendingDrag && e.pointerId === this.pendingDrag.pointerId) {
      if (Math.hypot(e.clientX - this.pendingDrag.startX, e.clientY - this.pendingDrag.startY) < DRAG_THRESHOLD_PX) {
        return;
      }
      const pending = this.pendingDrag;
      this.pendingDrag = null;
      this.startDrag(pending, e.clientX, e.clientY);
      return;
    }
    if (!this.activeDrag || e.pointerId !== this.activeDrag.pointerId) return;
    this.activeDrag.clientX = e.clientX;
    this.activeDrag.clientY = e.clientY;
    this.positionGhost(this.activeDrag);
    this.updateDragTarget(e.clientX, e.clientY);
  };

  private readonly onWindowPointerUp = (e: PointerEvent): void => {
    if (this.pendingDrag && e.pointerId === this.pendingDrag.pointerId) {
      this.cleanupDrag();
      return;
    }
    if (this.activeDrag && e.pointerId === this.activeDrag.pointerId) {
      this.finishDrag(true);
    }
  };

  private readonly onWindowPointerCancel = (e: PointerEvent): void => {
    if (
      (this.pendingDrag && e.pointerId === this.pendingDrag.pointerId) ||
      (this.activeDrag && e.pointerId === this.activeDrag.pointerId)
    ) {
      this.finishDrag(false);
    }
  };

  private readonly onWindowBlur = (): void => {
    if (this.activeDrag) this.finishDrag(true);
    else if (this.pendingDrag) this.cleanupDrag();
  };

  private readonly onDragKeyDown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.activeDrag) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.finishDrag(false);
  };

  // 拖拽时若指针移到顶部工具栏或底部预览区外侧，滚轮依然顺畅滚动分组列表
  private readonly onMaskWheelDuringDrag = (e: WheelEvent): void => {
    if (!this.activeDrag || !(e.target instanceof Element)) return;
    if (e.target.closest('.sorter-body,.sorter-preview')) return;
    e.preventDefault();
    this.body.scrollTop += e.deltaY;
  };

  private startDrag(pending: PendingDrag, clientX: number, clientY: number): void {
    const s = this.session;
    if (!s || !pending.chip.isConnected) {
      this.cleanupDrag();
      return;
    }
    this.weightPopover.close();
    window.getSelection()?.removeAllRanges();
    const preSnapshot = this.takeSnapshot();
    const preSig = this.layoutSignature();

    const ghost = pending.chip.cloneNode(true) as HTMLSpanElement;
    ghost.classList.remove('dragging');
    ghost.classList.add('s-chip-ghost');
    ghost.setAttribute('aria-hidden', 'true');
    document.body.appendChild(ghost);

    pending.chip.classList.add('dragging');
    this.mask.classList.add('is-dragging');
    s.drag = pending.chip;

    this.activeDrag = {
      chip: pending.chip,
      ghost,
      pointerId: pending.pointerId,
      offsetX: pending.offsetX,
      offsetY: pending.offsetY,
      clientX,
      clientY,
      preSnapshot,
      preSig
    };

    this.setDragOverLane(pending.chip.closest<HTMLElement>('.s-lane'));
    this.positionGhost(this.activeDrag);
    this.updateDragTarget(clientX, clientY);

    window.addEventListener('keydown', this.onDragKeyDown, true);
    this.mask.addEventListener('wheel', this.onMaskWheelDuringDrag, { passive: false });
    this.autoScrollLastTime = performance.now();
    this.autoScrollRaf = window.requestAnimationFrame(this.stepAutoScroll);
  }

  private positionGhost(drag: ActiveDrag): void {
    const x = drag.clientX - drag.offsetX;
    const y = drag.clientY - drag.offsetY;
    drag.ghost.style.transform = `translate3d(${x}px,${y}px,0)`;
  }

  private setDragOverLane(lane: HTMLElement | null): void {
    if (this.dragOverLane === lane) return;
    if (this.dragOverLane) this.dragOverLane.classList.remove('drag-over');
    this.dragOverLane = lane;
    if (lane) lane.classList.add('drag-over');
  }

  private readonly stepAutoScroll = (now: number): void => {
    if (!this.activeDrag) {
      this.autoScrollRaf = null;
      return;
    }
    const dt = Math.min(0.05, Math.max(0, (now - this.autoScrollLastTime) / 1000));
    this.autoScrollLastTime = now;

    const rect = this.body.getBoundingClientRect();
    const { clientX, clientY } = this.activeDrag;
    let vy = 0;

    if (clientX >= rect.left - 80 && clientX <= rect.right + 80) {
      if (clientY < rect.top + AUTO_SCROLL_EDGE_PX) {
        const raw = (rect.top + AUTO_SCROLL_EDGE_PX - clientY) / AUTO_SCROLL_EDGE_PX;
        const clamped = Math.min(1.5, raw);
        const eased = 0.15 + 0.85 * Math.min(1, clamped) ** 2;
        const boost = clamped > 1 ? 1 + (clamped - 1) * 0.7 : 1;
        vy = -AUTO_SCROLL_MAX_SPEED * eased * boost;
      } else if (clientY > rect.bottom - AUTO_SCROLL_EDGE_PX) {
        const raw = (clientY - (rect.bottom - AUTO_SCROLL_EDGE_PX)) / AUTO_SCROLL_EDGE_PX;
        const clamped = Math.min(1.5, raw);
        const eased = 0.15 + 0.85 * Math.min(1, clamped) ** 2;
        const boost = clamped > 1 ? 1 + (clamped - 1) * 0.7 : 1;
        vy = AUTO_SCROLL_MAX_SPEED * eased * boost;
      }
    }

    if (vy !== 0) {
      const prev = this.body.scrollTop;
      this.body.scrollTop = prev + vy * dt;
      if (this.body.scrollTop !== prev) {
        this.updateDragTarget(clientX, clientY);
      }
    }

    this.autoScrollRaf = window.requestAnimationFrame(this.stepAutoScroll);
  };

  private updateDragTarget(clientX: number, clientY: number): void {
    const drag = this.activeDrag;
    if (!this.session || !drag) return;
    const hit = document.elementFromPoint(clientX, clientY);
    if (!hit) return;
    if (hit === drag.chip || drag.chip.contains(hit)) return;

    const laneChips = hit.closest<HTMLElement>('.s-lane-chips');
    if (!laneChips || !this.body.contains(laneChips)) return;

    this.setDragOverLane(laneChips.closest<HTMLElement>('.s-lane'));
    const over = hit.closest<HTMLSpanElement>('.s-chip');
    if (over && over !== drag.chip && over.parentElement) {
      const r = over.getBoundingClientRect();
      const sameRow = clientY >= r.top && clientY <= r.bottom;
      const before = sameRow ? clientX < r.left + r.width / 2 : clientY < r.top + r.height / 2;
      this.moveChip(drag.chip, over.parentElement, over, before);
    } else if (!over) {
      const chips = [...laneChips.querySelectorAll<HTMLSpanElement>('.s-chip')].filter(x => x !== drag.chip);
      const last = chips[chips.length - 1];
      if (!last) {
        this.moveChip(drag.chip, laneChips, null, false);
        return;
      }
      const r = last.getBoundingClientRect();
      if (clientY > r.bottom || (clientY >= r.top && clientX > r.right)) {
        this.moveChip(drag.chip, laneChips, null, false);
      }
    }
  }

  private finishDrag(commit: boolean): void {
    const drag = this.activeDrag;
    const s = this.session;
    this.cleanupDrag();
    if (!drag || !s) return;

    // 防止松手落在按钮上时误触 click
    const suppressClick = (ev: MouseEvent): void => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener('click', suppressClick, true);
    window.setTimeout(() => window.removeEventListener('click', suppressClick, true), 0);

    if (commit) {
      this.syncFromDom();
      if (this.layoutSignature() !== drag.preSig) {
        this.pushSnapshot(drag.preSnapshot);
      }
    } else {
      s.groups = drag.preSnapshot.groups;
      s.items = drag.preSnapshot.items;
    }
    this.render();
  }

  private cleanupDrag(): void {
    this.pendingDrag = null;
    if (this.autoScrollRaf !== null) {
      window.cancelAnimationFrame(this.autoScrollRaf);
      this.autoScrollRaf = null;
    }
    window.removeEventListener('pointermove', this.onWindowPointerMove);
    window.removeEventListener('pointerup', this.onWindowPointerUp);
    window.removeEventListener('pointercancel', this.onWindowPointerCancel);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('keydown', this.onDragKeyDown, true);
    this.mask.removeEventListener('wheel', this.onMaskWheelDuringDrag);

    if (this.activeDrag) {
      this.activeDrag.chip.classList.remove('dragging');
      this.activeDrag.ghost.remove();
      this.activeDrag = null;
    }
    this.setDragOverLane(null);
    this.mask.classList.remove('is-dragging');
    if (this.session) {
      this.session.drag = null;
    }
  }
}
