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
  dragPreSnapshot: SorterSnapshot | null;
  dragPreSig: string;
}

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
    const items = new Map<string, PromptEntry>();
    for (const entry of this.store.getEntries(side)) {
      items.set(entry.key, { ...entry });
    }
    this.session = {
      side,
      items,
      groups: [{ id: 'unassigned', name: '未分组', fixed: true, keys: [...items.keys()] }],
      history: [],
      drag: null,
      dragPreSnapshot: null,
      dragPreSig: ''
    };
    this.mask.classList.add('open');
    this.body.scrollTop = 0;
    this.render();
  }

  close(): void {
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
              `<span class="s-chip ${item.side}${isRaw ? ' raw' : ''}" draggable="true" data-key="${escHtml(k)}" title="${title}">` +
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
    runFlipAnimation(allChips, rects, this.body, '.15s');
    this.updateMeta();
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
    chip.draggable = false;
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

    this.body.addEventListener('dragstart', e => {
      if (!this.session || !(e.target instanceof Element)) return;
      if (e.target.closest('.s-chip-btn,.s-edit-input')) {
        e.preventDefault();
        return;
      }
      const chip = e.target.closest<HTMLSpanElement>('.s-chip');
      if (!chip) return;
      this.session.drag = chip;
      this.session.dragPreSnapshot = this.takeSnapshot();
      this.session.dragPreSig = this.layoutSignature();
      chip.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', chip.dataset.key ?? '');
      }
    });

    // 修复：拖拽结束后若分组或顺序发生实际变化，推入撤销栈
    this.body.addEventListener('dragend', e => {
      if (!this.session) return;
      const chip = e.target instanceof Element ? e.target.closest<HTMLElement>('.s-chip') : null;
      if (chip) chip.classList.remove('dragging');
      const preSnap = this.session.dragPreSnapshot;
      const preSig = this.session.dragPreSig;
      this.syncFromDom();
      const postSig = this.layoutSignature();
      if (preSnap && postSig !== preSig) {
        this.pushSnapshot(preSnap);
      }
      this.session.drag = null;
      this.session.dragPreSnapshot = null;
      this.session.dragPreSig = '';
      this.render();
    });

    this.body.addEventListener('dragover', e => {
      if (!this.session || !this.session.drag || !(e.target instanceof Element)) return;
      const laneChips = e.target.closest<HTMLElement>('.s-lane-chips');
      if (!laneChips) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const over = e.target.closest<HTMLSpanElement>('.s-chip');
      if (over && over !== this.session.drag && over.parentElement) {
        const r = over.getBoundingClientRect();
        const sameRow = e.clientY >= r.top && e.clientY <= r.bottom;
        const before = sameRow ? e.clientX < r.left + r.width / 2 : e.clientY < r.top + r.height / 2;
        this.moveChip(this.session.drag, over.parentElement, over, before);
      } else if (!over) {
        const chips = [...laneChips.querySelectorAll<HTMLSpanElement>('.s-chip')].filter(
          x => x !== this.session!.drag
        );
        const last = chips[chips.length - 1];
        if (!last) {
          this.moveChip(this.session.drag, laneChips, null, false);
          return;
        }
        const r = last.getBoundingClientRect();
        if (e.clientY > r.bottom || (e.clientY >= r.top && e.clientX > r.right)) {
          this.moveChip(this.session.drag, laneChips, null, false);
        }
      }
    });

    this.body.addEventListener('drop', e => {
      if (this.session?.drag) e.preventDefault();
    });
  }
}
