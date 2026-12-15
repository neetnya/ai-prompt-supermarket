import { ALL_CATEGORY_ID, entryEn, entryZh, type CatEntry, type TagCatalog } from '../core/catalog';
import { SPEC_CATS, SUBS } from '../core/rules';
import { tagKey } from '../core/parser';
import type { PromptStore } from '../core/store';
import { byId } from './dom';

const BLOCK_SIZE = 100;
const LOAD_CHUNK = 3000;

const TAG_TEMPLATE = (() => {
  if (typeof document === 'undefined') return null;
  const b = document.createElement('span');
  b.className = 'tag';
  const zh = document.createElement('span');
  zh.className = 'zh';
  const en = document.createElement('span');
  en.className = 'en';
  b.append(zh, en);
  return b;
})();

export class LibraryModal {
  private readonly catalog: TagCatalog;
  private readonly store: PromptStore;

  private readonly mask = byId<HTMLDivElement>('libMask');
  private readonly closeBtn = byId<HTMLButtonElement>('closeLibBtn');
  private readonly libCount = byId<HTMLSpanElement>('libCount');
  private readonly allPillEl = byId<HTMLDivElement>('allPill');
  private readonly pillsEl = byId<HTMLDivElement>('pills');
  private readonly subsEl = byId<HTMLDivElement>('subsRow');
  private readonly panelEl = byId<HTMLDivElement>('tagpanel');

  private activeCat = ALL_CATEGORY_ID;
  private activeSub = '全部';
  private catFull = false;
  private rendered = false;
  private observer: IntersectionObserver | null = null;

  constructor(catalog: TagCatalog, store: PromptStore) {
    this.catalog = catalog;
    this.store = store;

    this.mask.addEventListener('click', e => {
      if (e.target === this.mask) this.close();
    });
    this.closeBtn.addEventListener('click', () => this.close());

    this.panelEl.addEventListener('click', e => {
      const target = e.target;
      if (!(target instanceof Element)) return;
      const el = target.closest<HTMLElement>('.tag');
      if (!el || !this.panelEl.contains(el)) return;
      e.stopPropagation();
      const en = el.dataset.en;
      if (!en) return;
      this.store.toggleKnownTag(en, el.dataset.zh);
    });
  }

  get isOpen(): boolean {
    return this.mask.classList.contains('open');
  }

  open(): void {
    this.mask.classList.add('open');
    if (!this.rendered) {
      this.rendered = true;
      this.renderPills();
      this.renderSubs();
      this.renderPanel();
    } else {
      this.syncTagStates();
    }
    this.updateCount();
    const cur = this.panelEl.querySelector<HTMLElement>('.tag.sel, .tag.neg-sel');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  close(): void {
    this.mask.classList.remove('open');
  }

  updateCount(): void {
    const n = this.store.getTotalCount();
    this.libCount.textContent = n ? `已选 ${n} 个` : '';
  }

  syncTagStates(): void {
    if (!this.isOpen) return;
    this.panelEl.querySelectorAll<HTMLElement>('.tag').forEach(el => {
      el.classList.remove('sel', 'neg-sel');
      const k = el.dataset.key ?? (el.dataset.en ? tagKey(el.dataset.en) : '');
      const state = k ? this.store.getTagState(k) : null;
      if (state === 'pos') el.classList.add('sel');
      else if (state === 'neg') el.classList.add('neg-sel');
    });
  }

  private clearObserver(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
  }

  private makePill(label: string, count: number | null, active: boolean, onClick: () => void): HTMLButtonElement {
    const p = document.createElement('button');
    p.className = 'pill' + (active ? ' active' : '');
    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = label;
    p.appendChild(nm);
    if (count !== null) {
      const n = document.createElement('span');
      n.className = 'n';
      n.textContent = count.toLocaleString();
      p.appendChild(n);
    }
    p.addEventListener('click', onClick);
    return p;
  }

  private renderPills(): void {
    this.allPillEl.innerHTML = '';
    this.pillsEl.innerHTML = '';
    this.allPillEl.appendChild(
      this.makePill('全部', this.catalog.allTags.length, this.activeCat === ALL_CATEGORY_ID, () => {
        this.activeCat = ALL_CATEGORY_ID;
        this.activeSub = '全部';
        this.catFull = false;
        this.renderPills();
        this.renderSubs();
        this.renderPanel();
      })
    );
    const frag = document.createDocumentFragment();
    for (const c of this.catalog.categoryNames) {
      const count = this.catalog.getCategoryTotalCount(c);
      frag.appendChild(
        this.makePill(c, count, c === this.activeCat, () => {
          this.activeCat = c;
          this.activeSub = '全部';
          this.catFull = false;
          this.renderPills();
          this.renderSubs();
          this.renderPanel();
        })
      );
    }
    this.pillsEl.appendChild(frag);
  }

  private renderSubs(): void {
    this.subsEl.innerHTML = '';
    const subs = SUBS[this.activeCat];
    if (!subs) return;
    const frag = document.createDocumentFragment();
    for (const s of Object.keys(subs)) {
      const b = document.createElement('button');
      b.className = 'sub-pill' + (s === this.activeSub ? ' active' : '');
      b.textContent = s;
      b.addEventListener('click', () => {
        this.activeSub = s;
        this.catFull = false;
        this.renderSubs();
        this.renderPanel();
      });
      frag.appendChild(b);
    }
    this.subsEl.appendChild(frag);
  }

  private makeTagNode(t: CatEntry): HTMLSpanElement {
    const en = entryEn(t);
    const zh = entryZh(t);
    const kk = tagKey(en);
    const state = this.store.getTagState(kk);
    const b = TAG_TEMPLATE ? (TAG_TEMPLATE.cloneNode(true) as HTMLSpanElement) : document.createElement('span');
    if (state === 'neg') b.className = 'tag neg-sel';
    else if (state === 'pos') b.className = 'tag sel';
    else b.className = 'tag';

    b.dataset.en = en;
    b.dataset.zh = zh;
    b.dataset.key = kk;

    const zhSpan = b.firstChild as HTMLSpanElement;
    const enSpan = b.lastChild as HTMLSpanElement;
    zhSpan.textContent = zh || en;
    enSpan.textContent = en.replace(/_/g, ' ');
    return b;
  }

  /** 按 BLOCK_SIZE 分块追加到正常文档流，配合 CSS content-visibility: auto 实现零 JS 滚动与零重叠 */
  private appendRange(container: HTMLElement, items: readonly CatEntry[], start: number, end: number): void {
    const frag = document.createDocumentFragment();
    for (let i = start; i < end; i += BLOCK_SIZE) {
      const block = document.createElement('div');
      block.className = 'tag-block';
      const limit = Math.min(i + BLOCK_SIZE, end);
      for (let j = i; j < limit; j++) {
        block.appendChild(this.makeTagNode(items[j]!));
      }
      frag.appendChild(block);
    }
    container.appendChild(frag);
  }

  private renderPanel(): void {
    this.clearObserver();
    this.panelEl.innerHTML = '';
    this.panelEl.scrollTop = 0;

    const isAll = this.activeCat === ALL_CATEGORY_ID;
    const isSpec = SPEC_CATS.has(this.activeCat);
    const fullItems = this.catalog.getCategoryItems(this.activeCat, this.activeSub, true);
    const baseItems = isSpec ? this.catalog.getCategoryItems(this.activeCat, this.activeSub, false) : fullItems;

    if (fullItems.length === 0) {
      this.panelEl.innerHTML = '<div class="empty">这个分类下暂无标签，换个分类看看</div>';
      return;
    }

    if (isAll) {
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = `「全部」= 全库最常用的 ${this.catalog.allTags.length.toLocaleString()} 条通用标签；完整 ${this.catalog.totalCount.toLocaleString()} 条请用页面上的搜索框查找`;
      this.panelEl.appendChild(note);
    }

    const listWrap = document.createElement('div');
    listWrap.className = 'vtags';
    this.panelEl.appendChild(listWrap);

    if (isSpec && this.catFull) {
      let renderedCount = 0;
      const bar = document.createElement('div');
      bar.className = 'load-more-bar';
      const status = document.createElement('span');
      const moreBtn = document.createElement('button');
      moreBtn.className = 'load-more';
      const collapseBtn = document.createElement('button');
      collapseBtn.className = 'load-more';
      collapseBtn.textContent = '收起至热门精选';
      collapseBtn.addEventListener('click', () => {
        this.catFull = false;
        this.renderPanel();
      });

      const loadNext = (): void => {
        if (renderedCount >= fullItems.length) return;
        const nextEnd = Math.min(renderedCount + LOAD_CHUNK, fullItems.length);
        this.appendRange(listWrap, fullItems, renderedCount, nextEnd);
        renderedCount = nextEnd;
        if (renderedCount < fullItems.length) {
          status.textContent = `已加载 ${renderedCount.toLocaleString()} / ${fullItems.length.toLocaleString()} 条`;
          moreBtn.textContent = '继续加载';
          moreBtn.style.display = '';
        } else {
          this.clearObserver();
          status.textContent = `已显示全部 ${fullItems.length.toLocaleString()} 条`;
          moreBtn.style.display = 'none';
        }
      };

      moreBtn.addEventListener('click', loadNext);
      bar.append(status, moreBtn, collapseBtn);
      this.panelEl.appendChild(bar);
      loadNext();

      // 滚到底部时自动追加下一批，无需手动反复点击，且滚动全程零 JS 计算
      if (typeof IntersectionObserver !== 'undefined' && renderedCount < fullItems.length) {
        this.observer = new IntersectionObserver(
          entries => {
            if (entries.some(e => e.isIntersecting)) loadNext();
          },
          { root: this.panelEl, rootMargin: '600px 0px' }
        );
        this.observer.observe(bar);
      }
      return;
    }

    this.appendRange(listWrap, baseItems, 0, baseItems.length);

    if (isSpec && fullItems.length > baseItems.length) {
      const bar = document.createElement('div');
      bar.className = 'load-more-bar';
      const btn = document.createElement('button');
      btn.className = 'load-more';
      btn.textContent = `加载全部 ${fullItems.length.toLocaleString()} 条`;
      btn.addEventListener('click', () => {
        this.catFull = true;
        this.renderPanel();
      });
      bar.appendChild(btn);
      this.panelEl.appendChild(bar);
    }
  }
}
