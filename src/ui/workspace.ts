import type { PromptEntry, Side, StoreChangeSource } from '../types';
import type { TagCatalog } from '../core/catalog';
import type { PromptStore } from '../core/store';
import { byId, copyText, escHtml, type ToastController } from './dom';
import { runFlipAnimation } from './flip';
import type { WeightPopover } from './weight-popover';

export interface WorkspaceCallbacks {
  onOpenSorter: (side: Side) => void;
  onOpenLibrary: () => void;
}

export class WorkspaceView {
  private readonly store: PromptStore;
  private readonly catalog: TagCatalog;
  private readonly toast: ToastController;
  private readonly weightPopover: WeightPopover;

  private readonly posOut = byId<HTMLTextAreaElement>('posOut');
  private readonly negOut = byId<HTMLTextAreaElement>('negOut');
  private readonly posChips = byId<HTMLDivElement>('posChips');
  private readonly negChips = byId<HTMLDivElement>('negChips');
  private readonly posCnt = byId<HTMLSpanElement>('posCnt');
  private readonly negCnt = byId<HTMLSpanElement>('negCnt');
  private readonly posChipCnt = byId<HTMLSpanElement>('posChipCnt');
  private readonly negChipCnt = byId<HTMLSpanElement>('negChipCnt');
  private readonly outputLangBtn = byId<HTMLButtonElement>('outputLangBtn');
  private readonly openLibBtn = byId<HTMLButtonElement>('openLibBtn');

  private dragChip: HTMLSpanElement | null = null;
  private dragSide: Side | null = null;

  constructor(
    store: PromptStore,
    catalog: TagCatalog,
    toast: ToastController,
    weightPopover: WeightPopover,
    callbacks: WorkspaceCallbacks
  ) {
    this.store = store;
    this.catalog = catalog;
    this.toast = toast;
    this.weightPopover = weightPopover;

    this.bindHeaderButtons(callbacks);
    this.bindTextareas();
    this.bindChipDragAndDrop();
  }

  private bindHeaderButtons(callbacks: WorkspaceCallbacks): void {
    this.outputLangBtn.addEventListener('click', () => this.store.toggleLanguage());
    this.openLibBtn.addEventListener('click', () => callbacks.onOpenLibrary());

    byId<HTMLButtonElement>('clearPosUnmatchedBtn').addEventListener('click', () => this.handleClearUnmatched('pos'));
    byId<HTMLButtonElement>('clearNegUnmatchedBtn').addEventListener('click', () => this.handleClearUnmatched('neg'));
    byId<HTMLButtonElement>('copyPosBtn').addEventListener('click', () =>
      copyText(this.posOut.value, '✓ 正面已复制', this.toast)
    );
    byId<HTMLButtonElement>('copyNegBtn').addEventListener('click', () =>
      copyText(this.negOut.value, '✓ 负面已复制', this.toast)
    );
    byId<HTMLButtonElement>('openPosSorterBtn').addEventListener('click', () => callbacks.onOpenSorter('pos'));
    byId<HTMLButtonElement>('openNegSorterBtn').addEventListener('click', () => callbacks.onOpenSorter('neg'));
    byId<HTMLButtonElement>('resetPosWeightsBtn').addEventListener('click', () => this.handleResetWeights('pos'));
    byId<HTMLButtonElement>('resetNegWeightsBtn').addEventListener('click', () => this.handleResetWeights('neg'));
  }

  private handleClearUnmatched(side: Side): void {
    const n = this.store.clearUnmatched(side);
    const label = side === 'neg' ? '负面' : '正面';
    this.toast.flash(n ? `✓ 已清理${label}区 ${n} 个未识别标签` : `✓ ${label}区没有未识别标签`);
  }

  private handleResetWeights(side: Side): void {
    const n = this.store.resetWeights(side);
    const label = side === 'neg' ? '负面' : '正面';
    this.toast.flash(n ? `✓ 已重置${label}区 ${n} 个标签的权重` : `✓ ${label}区没有自定义权重`);
  }

  private bindTextareas(): void {
    const pairs: Array<[HTMLTextAreaElement, Side]> = [
      [this.posOut, 'pos'],
      [this.negOut, 'neg']
    ];
    for (const [el, side] of pairs) {
      let timer: number | null = null;
      let composing = false;

      const sync = (isBlur: boolean): void => {
        if (timer !== null) {
          window.clearTimeout(timer);
          timer = null;
        }
        this.store.syncFromText(el.value, side, isBlur);
      };

      el.addEventListener('compositionstart', () => {
        composing = true;
      });
      el.addEventListener('compositionend', () => {
        composing = false;
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => sync(false), 450);
      });
      el.addEventListener('input', () => {
        if (composing) return;
        if (timer !== null) window.clearTimeout(timer);
        timer = window.setTimeout(() => sync(false), 450);
      });
      el.addEventListener('blur', () => {
        composing = false;
        sync(true);
      });
    }
  }

  private bindChipDragAndDrop(): void {
    const containers: Array<[HTMLDivElement, Side]> = [
      [this.posChips, 'pos'],
      [this.negChips, 'neg']
    ];
    for (const [container, side] of containers) {
      container.addEventListener('dragover', e => {
        if (!this.dragChip || this.dragSide !== side || this.dragChip.parentElement !== container) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
        const over = e.target instanceof Element ? e.target.closest<HTMLSpanElement>('.chip') : null;
        if (over && over !== this.dragChip) {
          const r = over.getBoundingClientRect();
          const before = e.clientY > r.bottom ? false : e.clientY < r.top ? true : e.clientX <= r.left + r.width / 2;
          this.moveChipPreview(container, over, before);
        } else if (!over) {
          const chips = [...container.querySelectorAll<HTMLSpanElement>('.chip')].filter(x => x !== this.dragChip);
          const last = chips[chips.length - 1];
          if (last) {
            const r = last.getBoundingClientRect();
            if (e.clientY > r.bottom || (e.clientY >= r.top && e.clientX > r.right)) {
              this.moveChipPreview(container, null, false);
            }
          }
        }
      });
      container.addEventListener('drop', e => {
        if (this.dragChip) e.preventDefault();
      });
    }
  }

  private moveChipPreview(container: HTMLDivElement, target: HTMLSpanElement | null, before: boolean): void {
    const chip = this.dragChip;
    if (!chip || chip.parentElement !== container || target === chip) return;
    const unchanged = target
      ? before
        ? target.previousElementSibling === chip
        : target.nextElementSibling === chip
      : container.lastElementChild === chip;
    if (unchanged) return;

    const siblings = [...container.querySelectorAll<HTMLSpanElement>('.chip')].filter(x => x !== chip);
    const rects = new Map<HTMLElement, DOMRect>();
    siblings.forEach(x => rects.set(x, x.getBoundingClientRect()));
    if (target) {
      if (before) target.before(chip);
      else target.after(chip);
    } else {
      container.appendChild(chip);
    }
    runFlipAnimation(siblings, rects, container, '.16s');
  }

  private commitChipOrder(side: Side): void {
    const container = side === 'pos' ? this.posChips : this.negChips;
    const keys = [...container.querySelectorAll<HTMLSpanElement>('.chip')]
      .map(c => c.dataset.key)
      .filter((k): k is string => Boolean(k));
    if (keys.length > 0) this.store.reorderSide(side, keys);
  }

  private selectChipInPrompt(entry: PromptEntry): void {
    const ta = entry.side === 'neg' ? this.negOut : this.posOut;
    const list = this.store.getEntries(entry.side);
    const idx = list.findIndex(x => x.key === entry.key);
    if (idx < 0) return;
    const tokens = list.map(x => this.store.formatEntry(x));
    let start = 0;
    for (let i = 0; i < idx; i++) start += tokens[i]!.length + 2;
    const token = tokens[idx]!;
    if (ta.value.slice(start, start + token.length) !== token) {
      const alt = ta.value.indexOf(token);
      if (alt < 0) return;
      start = alt;
    }
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(start, start + token.length);
    const ratio = start / Math.max(1, ta.value.length);
    ta.scrollTop = Math.max(0, ratio * (ta.scrollHeight - ta.clientHeight));
  }

  render(source: StoreChangeSource): void {
    const posList = this.store.getEntries('pos');
    const negList = this.store.getEntries('neg');

    // 关键修复：用户在文本框内实时输入时，不覆盖正在编辑的 textarea.value，避免光标跳到末尾和吞掉未输入完的文本
    if (source !== 'textarea-input-pos') {
      this.posOut.value = this.store.getFormatted('pos');
    }
    if (source !== 'textarea-input-neg') {
      this.negOut.value = this.store.getFormatted('neg');
    }

    this.posCnt.textContent = String(posList.length);
    this.negCnt.textContent = String(negList.length);
    this.posChipCnt.textContent = String(posList.length);
    this.negChipCnt.textContent = String(negList.length);

    const lang = this.store.getLanguage();
    document.documentElement.dataset.outputLang = lang;
    this.outputLangBtn.textContent = '输出语言：' + (lang === 'zh' ? '中文' : 'English');
    this.outputLangBtn.setAttribute('aria-label', `${this.outputLangBtn.textContent}，点击切换`);

    const total = this.store.getTotalCount();
    this.openLibBtn.textContent = total ? `选择标签 · ${total}` : '选择标签';

    this.renderChips(this.posChips, posList, 'pos');
    this.renderChips(this.negChips, negList, 'neg');
  }

  private renderChips(el: HTMLDivElement, list: readonly PromptEntry[], side: Side): void {
    el.innerHTML = '';
    if (list.length === 0) {
      const tip = document.createElement('div');
      tip.className = 'chips-empty';
      tip.textContent =
        side === 'neg'
          ? '暂无负面标签 · 负面词分类或点 ± 翻过来的标签会出现在这里'
          : '暂无标签 · 点右上角「选择标签」或在上方搜索框里挑';
      el.appendChild(tip);
      return;
    }

    const frag = document.createDocumentFragment();
    for (const entry of list) {
      const chip = document.createElement('span');
      const isRaw = entry.kind === 'raw';
      chip.className = `chip ${side}${isRaw ? ' raw' : ''}`;
      const wBadge =
        entry.weight !== null && entry.weight !== 1
          ? `<span class="w" title="权重 ${entry.weight}">${entry.weight}</span>`
          : '';

      if (isRaw) {
        chip.innerHTML =
          `<span class="x flip" title="点击切换正负">±</span>` +
          `<span class="en">${escHtml(entry.text)}</span>${wBadge}` +
          `<span class="raw-badge" title="未匹配到数据库，保留原文；右键可设权重">?</span>` +
          `<span class="x del" title="删除该提示词">×</span>`;
      } else {
        const zh = this.catalog.labelFor(entry.en, entry.zh);
        chip.innerHTML =
          `<span class="x flip" title="点击切换正负">±</span>` +
          `<span class="zh">${escHtml(zh)}</span>` +
          `<span class="en">${escHtml(entry.en.replace(/_/g, ' '))}</span>${wBadge}` +
          `<span class="x del" title="删除该提示词">×</span>`;
      }

      chip.draggable = true;
      chip.dataset.key = entry.key;

      // 修复：raw 标签同样支持右键设置权重
      chip.addEventListener('contextmenu', e => {
        e.preventDefault();
        this.weightPopover.open(chip, {
          initialWeight: entry.weight,
          onApply: nextWeight => this.store.setWeight(side, entry.key, nextWeight)
        });
      });

      chip.addEventListener('dblclick', e => {
        if (e.target instanceof Element && e.target.closest('.x')) return;
        this.selectChipInPrompt(entry);
      });

      chip.querySelector('.flip')?.addEventListener('click', e => {
        e.stopPropagation();
        this.store.flipSide(side, entry.key);
      });

      chip.querySelector('.del')?.addEventListener('click', e => {
        e.stopPropagation();
        this.store.removeEntry(side, entry.key);
      });

      chip.addEventListener('dragstart', e => {
        this.dragChip = chip;
        this.dragSide = side;
        if (e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', entry.kind === 'raw' ? entry.text : entry.en);
        }
        chip.classList.add('dragging');
      });

      chip.addEventListener('dragend', () => {
        chip.classList.remove('dragging');
        const committedSide = this.dragSide;
        this.dragChip = null;
        this.dragSide = null;
        if (committedSide) this.commitChipOrder(committedSide);
      });

      frag.appendChild(chip);
    }
    el.appendChild(frag);
  }
}
