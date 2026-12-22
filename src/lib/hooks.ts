'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useLatest } from './use-latest';

export function useDebounced<T>(value: T, delayMs: number) {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

export type InfiniteState<T> = {
  items: T[];
  total: number;
  /** Provider offset can exceed the number of tracks shown when rows are unavailable. */
  nextOffset: number;
  loading: boolean;
  loadingMore: boolean;
  /** Re-reading the loaded prefix without replacing visible rows mid-request. */
  readonly refreshing: boolean;
  readonly refreshFailed: boolean;
  error: string;
  hasMore: boolean;
  loadMore: () => void;
  refresh: () => Promise<void>;
  retry: () => void;
  /** Drop local rows; reload provider-cursor lists whose offsets may have shifted. */
  removeWhere: (predicate: (item: T) => boolean) => void;
  /** Patch loaded items locally (e.g. a toggled like). */
  updateWhere: (predicate: (item: T) => boolean, update: (item: T) => T) => void;
  /** Put items first and count them in the total (e.g. a comment just posted). */
  prepend: (items: T[]) => void;
};

type Page<T> = { items: T[]; total: number; hasMore: boolean; nextOffset?: number };
type ResolvedPage<T> = Page<T> & { nextOffset: number; providerCursor: boolean };
type State<T> = ResolvedPage<T> & { request: string; loadingMore: boolean; refreshing: boolean; error: string; retry?: 'more' | 'refresh' };

function resolvePage<T>(page: Page<T>, offset: number): ResolvedPage<T> {
  const nextOffset = page.nextOffset ?? offset + page.items.length;
  if (!Number.isSafeInteger(nextOffset) || nextOffset < offset || (page.hasMore && nextOffset <= offset)) {
    throw new Error('分页位置无效，请重试');
  }
  return { ...page, nextOffset, providerCursor: page.nextOffset !== undefined };
}

/**
 * Offset-paged list keyed by `key`. Changing the key resets and reloads;
 * `loadMore` appends the next page and ignores calls while one is in flight.
 * Loading is derived from whether state belongs to the current request.
 */
export function useInfiniteList<T>(key: string, loadPage: (offset: number, signal: AbortSignal) => Promise<Page<T>>): InfiniteState<T> {
  const [revision, setRevision] = useState(0);
  const request = `${key}#${revision}`;
  const [state, setState] = useState<State<T> | null>(null);
  const loader = useLatest(loadPage);
  const latest = useLatest({ state, request });
  const controller = useRef<AbortController | null>(null);
  const paging = useRef(false);

  useEffect(() => {
    controller.current?.abort();
    paging.current = false;
    const current = new AbortController();
    controller.current = current;
    loader.current(0, current.signal)
      .then(page => { if (!current.signal.aborted) setState({ request, ...resolvePage(page, 0), loadingMore: false, refreshing: false, error: '' }); })
      .catch(error => {
        if (!current.signal.aborted) setState({ request, items: [], total: 0, hasMore: false, nextOffset: 0, providerCursor: false, loadingMore: false, refreshing: false, error: error instanceof Error ? error.message : '加载失败' });
      });
    return () => { current.abort(); controller.current?.abort(); };
  }, [request, loader]);

  const loadMore = useCallback(() => {
    const { state: snapshot, request: active } = latest.current;
    if (!snapshot || snapshot.request !== active || snapshot.loadingMore || paging.current || !snapshot.hasMore || snapshot.retry === 'refresh') return;
    paging.current = true;
    const current = new AbortController();
    controller.current = current;
    setState(previous => (previous ? { ...previous, loadingMore: true, refreshing: false, error: '', retry: undefined } : previous));
    loader.current(snapshot.nextOffset, current.signal)
      .then(page => {
        if (current.signal.aborted) return;
        const resolved = resolvePage(page, snapshot.nextOffset);
        setState(previous => (previous?.request !== active ? previous : { ...previous, ...resolved, items: [...previous.items, ...resolved.items], loadingMore: false, refreshing: false, error: '', retry: undefined }));
      })
      .catch(error => {
        if (!current.signal.aborted) setState(previous => (previous?.request === active
          ? { ...previous, loadingMore: false, refreshing: false, error: error instanceof Error ? error.message : '加载更多失败，请重试', retry: 'more' } : previous));
      })
      .finally(() => { if (controller.current === current) paging.current = false; });
  }, [latest, loader]);

  const refresh = useCallback(async () => {
    const active = latest.current;
    const before = active.state;
    if (!before || before.request !== active.request) return;
    controller.current?.abort();
    paging.current = true;
    const current = new AbortController();
    controller.current = current;
    const depth = before.nextOffset;
    setState(previous => previous?.request !== active.request ? previous : { ...previous, loadingMore: true, refreshing: true, error: '', retry: undefined });
    try {
      const items: T[] = [];
      let offset = 0;
      let page: ResolvedPage<T>;
      do {
        const result = await loader.current(offset, current.signal);
        if (current.signal.aborted) return;
        page = resolvePage(result, offset);
        items.push(...page.items);
        offset = page.nextOffset;
      } while (page.hasMore && offset < depth);
      setState(previous => previous?.request !== active.request ? previous : {
        ...previous, ...page, items, loadingMore: false, refreshing: false, error: '', retry: undefined,
      });
    } catch (error) {
      if (!current.signal.aborted) setState(previous => previous?.request !== active.request ? previous : {
        ...previous, loadingMore: false, refreshing: false, error: error instanceof Error ? error.message : '刷新失败，请重试', retry: 'refresh',
      });
    } finally {
      if (controller.current === current) paging.current = false;
    }
  }, [latest, loader]);

  const retry = useCallback(() => {
    const snapshot = latest.current.state;
    if (snapshot?.request === latest.current.request && snapshot.error && snapshot.retry === 'refresh') void refresh();
    else if (snapshot?.request === latest.current.request && snapshot.items.length && snapshot.error) loadMore();
    else setRevision(value => value + 1);
  }, [latest, loadMore, refresh]);
  const removeWhere = useCallback((predicate: (item: T) => boolean) => {
    const active = latest.current;
    const before = active.state;
    if (!before || before.request !== active.request || !before.items.some(predicate)) return;
    controller.current?.abort();
    // A provider cursor may represent a page boundary rather than a row count.
    // Re-read after an edit instead of guessing the new boundary.
    if (before.providerCursor) {
      void refresh();
      return;
    }
    paging.current = false;
    setState(previous => {
      if (previous?.request !== active.request) return previous;
      const items = previous.items.filter(item => !predicate(item));
      const removed = previous.items.length - items.length;
      return removed ? {
        ...previous,
        items,
        total: Math.max(0, previous.total - removed),
        nextOffset: Math.max(0, previous.nextOffset - removed),
        loadingMore: false,
      } : { ...previous, loadingMore: false };
    });
  }, [latest, refresh]);
  const updateWhere = useCallback((predicate: (item: T) => boolean, update: (item: T) => T) => {
    setState(previous => (previous ? { ...previous, items: previous.items.map(item => (predicate(item) ? update(item) : item)) } : previous));
  }, []);
  const prepend = useCallback((items: T[]) => {
    if (!items.length) return;
    const active = latest.current;
    if (active.state?.request !== active.request) return;
    controller.current?.abort();
    if (active.state.providerCursor) {
      void refresh();
      return;
    }
    paging.current = false;
    setState(previous => previous?.request !== active.request ? previous : {
      ...previous,
      items: [...items, ...previous.items],
      total: previous.total + items.length,
      nextOffset: previous.nextOffset + items.length,
      loadingMore: false,
    });
  }, [latest, refresh]);

  const ready = state?.request === request;
  return {
    items: ready ? state.items : [],
    total: ready ? state.total : 0,
    nextOffset: ready ? state.nextOffset : 0,
    hasMore: ready ? state.hasMore : false,
    loadingMore: ready ? state.loadingMore : false,
    refreshing: ready ? state.refreshing : false,
    refreshFailed: ready ? state.retry === 'refresh' : false,
    error: ready ? state.error : '',
    loading: !ready,
    loadMore,
    retry,
    refresh,
    removeWhere,
    updateWhere,
    prepend,
  };
}

/** Calls `onReach` whenever the returned ref's element nears the scroll viewport. */
export function useReachEnd(onReach: () => void, deps: unknown[]) {
  const ref = useRef<HTMLDivElement>(null);
  const callback = useLatest(onReach);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const root = node.closest<HTMLElement>('[data-scroll-root]');
    const observer = new IntersectionObserver(entries => { if (entries[0]?.isIntersecting) callback.current(); }, { root, rootMargin: '500px' });
    observer.observe(node);
    return () => observer.disconnect();
    // `deps` re-arm the observer when the list grows (the sentinel may still be in view).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return ref;
}
