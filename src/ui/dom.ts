const HTML_ESC_MAP: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function escHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, c => HTML_ESC_MAP[c] ?? c);
}

export function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing required DOM element: #${id}`);
  return el as T;
}

export class ToastController {
  private readonly el: HTMLElement;
  private timer: number | null = null;

  constructor(el: HTMLElement) {
    this.el = el;
  }

  flash(msg: string, isErr = false): void {
    this.el.textContent = msg;
    this.el.classList.toggle('err', isErr || msg.startsWith('✗'));
    this.el.classList.add('show');
    if (this.timer !== null) window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.el.classList.remove('show');
      this.timer = null;
    }, 1800);
  }
}

function fallbackCopy(text: string): boolean {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  ta.remove();
  return ok;
}

export function copyText(text: string, okMsg: string, toast: ToastController): void {
  if (!text) return;
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard
      .writeText(text)
      .then(() => toast.flash(okMsg))
      .catch(() => {
        const ok = fallbackCopy(text);
        toast.flash(ok ? okMsg : '✗ 复制失败，请手动 Ctrl+C', !ok);
      });
  } else {
    const ok = fallbackCopy(text);
    toast.flash(ok ? okMsg : '✗ 复制失败，请手动 Ctrl+C', !ok);
  }
}
