import type { ToastController } from './dom';

export interface WeightPopoverOptions {
  initialWeight: number | null;
  onApply: (nextWeight: number | null) => void;
}

/** 仅允许非负阿拉伯数字及最多一个小数点 */
function sanitizeDecimalInput(raw: string): string {
  let out = '';
  let seenDot = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (ch >= '0' && ch <= '9') {
      out += ch;
    } else if (ch === '.' && !seenDot) {
      seenDot = true;
      out += ch;
    }
  }
  return out;
}

export class WeightPopover {
  private readonly toast: ToastController;
  private el: HTMLDivElement | null = null;
  private commitFn: ((closeOnInvalid: boolean) => void) | null = null;

  constructor(toast: ToastController) {
    this.toast = toast;
    document.addEventListener('click', e => {
      if (!this.el) return;
      const target = e.target;
      if (target instanceof Element && target.closest('.w-edit')) return;
      this.commitFn?.(true);
    });
    window.addEventListener('resize', () => this.close());
    document.addEventListener(
      'scroll',
      e => {
        if (!this.el) return;
        const target = e.target;
        if (target instanceof Node && this.el.contains(target)) return;
        this.close();
      },
      true
    );
  }

  get isOpen(): boolean {
    return this.el !== null;
  }

  close(): void {
    if (this.el) {
      this.el.remove();
      this.el = null;
      this.commitFn = null;
    }
  }

  open(anchor: HTMLElement, options: WeightPopoverOptions): void {
    this.close();

    const ed = document.createElement('div');
    ed.className = 'w-edit';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'w-input';
    input.value = String(options.initialWeight ?? 1);
    input.title = '只认阿拉伯数字，Enter 确认';

    const dec = document.createElement('button');
    dec.className = 'w-step';
    dec.textContent = '−';

    const inc = document.createElement('button');
    inc.className = 'w-step';
    inc.textContent = '+';

    const rst = document.createElement('button');
    rst.className = 'w-reset';
    rst.textContent = '重置';

    input.addEventListener('input', () => {
      const cleaned = sanitizeDecimalInput(input.value);
      if (cleaned !== input.value) input.value = cleaned;
    });

    const step = (delta: number): void => {
      const parsed = Number.parseFloat(input.value);
      const base = Number.isFinite(parsed) ? parsed : 1;
      input.value = String(Math.max(0, Math.round((base + delta) * 100) / 100));
    };

    const commit = (closeOnInvalid: boolean): void => {
      const v = input.value.trim();
      if (!/^\d+(\.\d+)?$/.test(v) || !Number.isFinite(Number(v))) {
        this.toast.flash('✗ 权重只认阿拉伯数字', true);
        if (closeOnInvalid) this.close();
        return;
      }
      const n = Number.parseFloat(v);
      const nextWeight = n === 1 ? null : Math.round(n * 100) / 100;
      if (nextWeight !== (options.initialWeight ?? null)) {
        options.onApply(nextWeight);
      }
      this.close();
    };

    dec.addEventListener('click', () => step(-0.1));
    inc.addEventListener('click', () => step(0.1));
    rst.addEventListener('click', () => {
      input.value = '1';
      commit(true);
    });

    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        e.preventDefault();
        commit(false);
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });

    ed.append(dec, input, inc, rst);
    document.body.appendChild(ed);

    const rect = anchor.getBoundingClientRect();
    const edW = ed.offsetWidth || 168;
    const edH = ed.offsetHeight || 34;
    ed.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - edW - 4))}px`;
    const top = rect.bottom + 4 + edH > window.innerHeight ? Math.max(4, rect.top - edH - 4) : rect.bottom + 4;
    ed.style.top = `${top}px`;

    input.focus();
    input.select();

    this.el = ed;
    this.commitFn = commit;
  }
}
