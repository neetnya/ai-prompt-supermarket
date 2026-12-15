import type { SearchHit } from '../types';
import type { SearchEngine } from '../core/search-worker';
import { tagKey } from '../core/parser';
import type { PromptStore } from '../core/store';
import { byId, escHtml } from './dom';

export class SearchBar {
  private readonly engine: SearchEngine;
  private readonly store: PromptStore;

  private readonly input = byId<HTMLInputElement>('search');
  private readonly resultsEl = byId<HTMLDivElement>('searchRes');

  private hits: SearchHit[] = [];
  private activeIdx = -1;
  private composing = false;
  private timer: number | null = null;
  private reqSeq = 0;

  constructor(engine: SearchEngine, store: PromptStore) {
    this.engine = engine;
    this.store = store;
    this.bindEvents();
  }

  private bindEvents(): void {
    const schedule = (): void => {
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => void this.runSearch(), 90);
    };

    this.input.addEventListener('compositionstart', () => {
      this.composing = true;
    });
    this.input.addEventListener('compositionend', () => {
      this.composing = false;
      schedule();
    });
    this.input.addEventListener('input', () => {
      if (!this.composing) schedule();
    });
    this.input.addEventListener('focus', () => {
      if (this.input.value.trim()) void this.runSearch();
    });

    this.input.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        this.hide();
        this.input.blur();
        return;
      }
      if (!this.resultsEl.classList.contains('show') || this.hits.length === 0) return;
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        this.setActive(this.activeIdx < 0 ? 0 : this.activeIdx + 1);
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        this.setActive(this.activeIdx <= 0 ? this.hits.length - 1 : this.activeIdx - 1);
      } else if (e.key === 'Enter' && !this.composing && !e.isComposing) {
        e.preventDefault();
        const rows = this.resultsEl.querySelectorAll<HTMLElement>('.r-tag');
        const target = rows[this.activeIdx >= 0 ? this.activeIdx : 0];
        if (target) this.pickItem(target);
      }
    });

    this.resultsEl.addEventListener('click', e => {
      if (!(e.target instanceof Element)) return;
      const el = e.target.closest<HTMLElement>('.r-tag');
      if (el) this.pickItem(el);
    });

    document.addEventListener('pointerdown', e => {
      if (e.target instanceof Element && e.target.closest('.search')) return;
      this.hide();
    });

    const topbar = document.querySelector('.topbar');
    topbar?.addEventListener(
      'scroll',
      () => {
        if (this.resultsEl.classList.contains('show')) this.layout();
      },
      { passive: true }
    );
    window.addEventListener('resize', () => {
      if (this.resultsEl.classList.contains('show')) this.layout();
    });
  }

  private hide(): void {
    this.resultsEl.classList.remove('show');
    this.activeIdx = -1;
  }

  private setActive(idx: number): void {
    const rows = this.resultsEl.querySelectorAll<HTMLElement>('.r-tag');
    if (rows.length === 0) {
      this.activeIdx = -1;
      return;
    }
    this.activeIdx = ((idx % rows.length) + rows.length) % rows.length;
    rows.forEach((el, i) => el.classList.toggle('active', i === this.activeIdx));
    rows[this.activeIdx]?.scrollIntoView({ block: 'nearest' });
  }

  private pickItem(el: HTMLElement): void {
    const en = el.dataset.en;
    if (!en) return;
    this.store.toggleKnownTag(en);
    this.input.value = '';
    this.hide();
  }

  private async runSearch(): Promise<void> {
    const query = this.input.value.trim();
    if (!query) {
      this.hits = [];
      this.hide();
      return;
    }
    const seq = ++this.reqSeq;
    const hits = await this.engine.search(query, 60);
    // 丢弃过期异步结果，避免快速输入时旧结果覆盖新结果
    if (seq !== this.reqSeq) return;
    this.hits = hits;
    this.activeIdx = -1;
    this.resultsEl.innerHTML =
      hits
        .map(({ en, zh, enKey }) => {
          const state = this.store.getTagState(enKey);
          const stateCls = state === 'neg' ? ' neg-sel' : state === 'pos' ? ' sel' : '';
          return (
            `<div class="r-tag${stateCls}" role="option" data-en="${escHtml(en)}" data-key="${escHtml(enKey)}">` +
            `<span class="zh">${escHtml(zh)}</span>` +
            `<span class="en">${escHtml(en.replace(/_/g, ' '))}</span>` +
            `</div>`
          );
        })
        .join('') || '<div class="empty">无匹配</div>';
    this.resultsEl.classList.add('show');
    this.layout();
  }

  syncTagStates(): void {
    if (!this.resultsEl.classList.contains('show')) return;
    this.resultsEl.querySelectorAll<HTMLElement>('.r-tag').forEach(el => {
      el.classList.remove('sel', 'neg-sel');
      const k = el.dataset.key ?? (el.dataset.en ? tagKey(el.dataset.en) : '');
      const state = k ? this.store.getTagState(k) : null;
      if (state === 'pos') el.classList.add('sel');
      else if (state === 'neg') el.classList.add('neg-sel');
    });
  }

  private layout(): void {
    const r = this.input.getBoundingClientRect();
    if (!r.width || r.bottom < 0 || r.bottom > window.innerHeight) {
      this.hide();
      return;
    }
    const w = Math.min(r.width, 520);
    this.resultsEl.style.width = `${w}px`;
    this.resultsEl.style.left = `${Math.max(6, Math.min(r.left, window.innerWidth - w - 6))}px`;
    this.resultsEl.style.top = `${Math.round(r.bottom + 4)}px`;
    this.resultsEl.style.maxHeight = `${Math.max(
      140,
      Math.min(480, window.innerHeight * 0.58, window.innerHeight - r.bottom - 16)
    )}px`;
  }
}
