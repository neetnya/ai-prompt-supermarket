import type { SearchHit } from '../types';
import { CURATED, CURATED_ZH } from './rules';
import type { TagCatalog } from './catalog';

/**
 * 离主线程搜索：将搜索逻辑内联为 Blob Web Worker，避免 33.7 万条全库扫描阻塞输入。
 * 若运行环境（例如部分严格限制 file:// 的浏览器）不支持 Blob Worker，自动无感降级为主线程搜索。
 */

interface WorkerSearchResponse {
  id: number;
  hits: SearchHit[];
}

function createWorkerSource(): string {
  return `
    const CURATED_ZH = ${JSON.stringify(CURATED_ZH)};
    const CURATED_LIST = ${JSON.stringify(Object.values(CURATED).flat())};
    const norm = s => String(s).trim().toLowerCase().replace(/[_\\s]+/g, ' ');
    const patches = new Map(Object.entries(CURATED_ZH).map(([en, zh]) => [norm(en), zh]));

    function unescapeField(s) {
      if (!s.includes('\\\\')) return s;
      let out = '';
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (ch === '\\\\' && i + 1 < s.length) {
          const next = s[++i];
          if (next === 't') out += '\\t';
          else if (next === 'n') out += '\\n';
          else if (next === 'r') out += '\\r';
          else out += next;
        } else {
          out += ch;
        }
      }
      return out;
    }

    let index = null;

    function buildIndex(rawData) {
      const seen = new Map();
      const list = [];
      const add = (en, zh, zhRaw) => {
        const enKey = norm(en);
        if (seen.has(enKey)) return;
        seen.set(enKey, true);
        const finalZh = patches.get(enKey) || zh || en;
        const zhKey = norm(finalZh);
        const zhRawKey = norm(zhRaw || '');
        list.push({ en, zh: finalZh, enKey, zhKey, zhRawKey, search: enKey + '\\0' + zhKey + '\\0' + zhRawKey });
      };

      if (rawData) {
        const lines = rawData.split('\\n');
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          if (!line) continue;
          const t1 = line.indexOf('\\t');
          const t2 = line.indexOf('\\t', t1 + 1);
          if (t1 < 0 || t2 < 0) continue;
          const en = unescapeField(line.slice(0, t1));
          const zh = unescapeField(line.slice(t1 + 1, t2));
          add(en, zh, zh);
        }
      }
      for (const [en, zh] of Object.entries(CURATED_ZH)) add(en, zh, null);
      for (const en of CURATED_LIST) add(en, CURATED_ZH[en] || en, null);
      index = list;
    }

    self.onmessage = function (e) {
      const msg = e.data;
      if (msg.type === 'init') {
        buildIndex(msg.rawData);
        return;
      }
      if (msg.type === 'search') {
        const q = norm(msg.query);
        const limit = msg.limit || 60;
        if (!q || !index) {
          self.postMessage({ id: msg.id, hits: [] });
          return;
        }
        const exact = [], prefix = [], sub = [];
        for (let i = 0; i < index.length; i++) {
          const item = index[i];
          if (!item.search.includes(q)) continue;
          if (item.enKey === q || item.zhKey === q || item.zhRawKey === q) {
            exact.push({ en: item.en, zh: item.zh, enKey: item.enKey });
          } else if (item.enKey.startsWith(q) || item.zhKey.startsWith(q) || item.zhRawKey.startsWith(q)) {
            if (exact.length + prefix.length < limit) prefix.push({ en: item.en, zh: item.zh, enKey: item.enKey });
          } else if (sub.length < limit) {
            sub.push({ en: item.en, zh: item.zh, enKey: item.enKey });
          }
          if (exact.length >= limit) break;
        }
        self.postMessage({ id: msg.id, hits: exact.concat(prefix, sub).slice(0, limit) });
      }
    };
  `;
}

export class SearchEngine {
  private readonly catalog: TagCatalog;
  private readonly rawData: string;
  private worker: Worker | null = null;
  private workerFailed = false;
  private workerUrl: string | null = null;
  private seq = 0;
  private pending = new Map<number, (hits: SearchHit[]) => void>();

  constructor(catalog: TagCatalog, rawData: string) {
    this.catalog = catalog;
    this.rawData = rawData;
  }

  private ensureWorker(): Worker | null {
    if (this.workerFailed) return null;
    if (this.worker) return this.worker;
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
      this.workerFailed = true;
      return null;
    }
    try {
      const blob = new Blob([createWorkerSource()], { type: 'application/javascript' });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url);
      this.workerUrl = url;
      worker.onmessage = (e: MessageEvent<WorkerSearchResponse>) => {
        const resolver = this.pending.get(e.data.id);
        if (resolver) {
          this.pending.delete(e.data.id);
          resolver(e.data.hits);
        }
      };
      worker.onerror = () => {
        this.fallbackAll();
      };
      worker.postMessage({ type: 'init', rawData: this.rawData });
      this.worker = worker;
      return worker;
    } catch {
      this.workerFailed = true;
      return null;
    }
  }

  private fallbackAll(): void {
    this.workerFailed = true;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    this.pending.forEach(resolve => resolve([]));
    this.pending.clear();
  }

  search(query: string, limit = 60): Promise<SearchHit[]> {
    const worker = this.ensureWorker();
    if (!worker) {
      return Promise.resolve(this.catalog.search(query, limit));
    }
    const id = ++this.seq;
    return new Promise<SearchHit[]>(resolve => {
      this.pending.set(id, resolve);
      try {
        worker.postMessage({ type: 'search', id, query, limit });
      } catch {
        this.pending.delete(id);
        this.fallbackAll();
        resolve(this.catalog.search(query, limit));
      }
    });
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    if (this.workerUrl) {
      URL.revokeObjectURL(this.workerUrl);
      this.workerUrl = null;
    }
    this.pending.clear();
  }
}
