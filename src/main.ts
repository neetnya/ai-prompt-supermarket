import { decodeTagData } from './core/codec';
import { TagCatalog } from './core/catalog';
import { SearchEngine } from './core/search-worker';
import { PromptStore } from './core/store';
import { byId, ToastController } from './ui/dom';
import { LibraryModal } from './ui/library-modal';
import { SearchBar } from './ui/search-bar';
import { SorterModal } from './ui/sorter-modal';
import { WeightPopover } from './ui/weight-popover';
import { WorkspaceView } from './ui/workspace';

declare global {
  interface Window {
    __RAW_TAGS_DATA__?: string;
  }
}

function bootstrap(): void {
  const rawData = typeof window.__RAW_TAGS_DATA__ === 'string' ? window.__RAW_TAGS_DATA__ : '';
  const rows = decodeTagData(rawData);

  const catalog = new TagCatalog(rows);
  const searchEngine = new SearchEngine(catalog, rawData);
  const store = new PromptStore(catalog);

  const toast = new ToastController(byId<HTMLDivElement>('toast'));
  const weightPopover = new WeightPopover(toast);
  const libraryModal = new LibraryModal(catalog, store);
  const sorterModal = new SorterModal(catalog, store, toast, weightPopover);
  const searchBar = new SearchBar(searchEngine, store);
  const workspace = new WorkspaceView(store, catalog, toast, weightPopover, {
    onOpenLibrary: () => libraryModal.open(),
    onOpenSorter: side => sorterModal.open(side)
  });

  store.subscribe(source => {
    workspace.render(source);
    libraryModal.updateCount();
    libraryModal.syncTagStates();
    searchBar.syncTagStates();
  });

  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    if (weightPopover.isOpen) {
      weightPopover.close();
      return;
    }
    if (sorterModal.isOpen) {
      sorterModal.close();
      return;
    }
    if (libraryModal.isOpen) {
      libraryModal.close();
    }
  });

  byId<HTMLSpanElement>('meta').textContent = `全量 ${catalog.totalCount.toLocaleString()} 标签`;
  workspace.render('external');

  // 首帧渲染后空闲预热匹配索引
  const warmTagIndex = (): void => {
    catalog.ensureTagIndex();
  };
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => void })
    .requestIdleCallback;
  if (typeof ric === 'function') ric(warmTagIndex, { timeout: 1500 });
  else window.setTimeout(warmTagIndex, 120);
}

bootstrap();
