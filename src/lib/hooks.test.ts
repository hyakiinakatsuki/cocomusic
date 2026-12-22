import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { useInfiniteList, type InfiniteState } from './hooks.ts';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

test('pagination reports errors, retries the same offset and prevents duplicate in-flight calls', async () => {
  let list!: InfiniteState<number>;
  let fail = true;
  const offsets: number[] = [];
  const load = async (offset: number) => {
    offsets.push(offset);
    if (offset === 50 && fail) throw new Error('network unavailable');
    return offset
      ? { items: [50], total: 100, hasMore: false, nextOffset: 100 }
      : { items: Array.from({ length: 49 }, (_, index) => index + 1), total: 100, hasMore: true, nextOffset: 50 };
  };
  function Probe() { list = useInfiniteList('songs', load); return null; }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { list.loadMore(); list.loadMore(); });
    assert.deepEqual(offsets, [0, 50]);
    assert.equal(list.items.length, 49);
    assert.equal(list.nextOffset, 50);
    assert.equal(list.hasMore, true);
    assert.match(list.error, /network unavailable/);
    fail = false;
    await act(async () => { list.retry(); });
    assert.deepEqual(offsets, [0, 50, 50]);
    assert.equal(list.items.length, 50);
    assert.equal(list.nextOffset, 100);
    assert.equal(list.error, '');
    assert.equal(list.hasMore, false);
  } finally { if (root) await act(async () => root.unmount()); }
});

test('changing the list or unmounting aborts an outstanding next-page request', async () => {
  let list!: InfiniteState<number>;
  let signal!: AbortSignal;
  let reject!: (error: Error) => void;
  const load = (offset: number, current: AbortSignal) => {
    if (!offset) return Promise.resolve({ items: [1], total: 2, hasMore: true });
    signal = current;
    return new Promise<{ items: number[]; total: number; hasMore: boolean }>((_, no) => { reject = no; });
  };
  function Probe({ name }: { name: string }) { list = useInfiniteList(name, load); return null; }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(Probe, { name: 'old' })); });
    await act(async () => { list.loadMore(); });
    await act(async () => { root.update(createElement(Probe, { name: 'new' })); });
    assert.equal(signal.aborted, true);
    await act(async () => reject(new Error('late failure')));
    assert.equal(list.error, '');
    await act(async () => { list.loadMore(); });
    await act(async () => root.unmount());
    assert.equal(signal.aborted, true);
    await act(async () => reject(new Error('unmounted')));
  } finally { if (root) await act(async () => root.unmount()); }
});

test('removing and prepending count-paged rows adjusts the next offset', async () => {
  let list!: InfiniteState<number>;
  const offsets: number[] = [];
  const load = async (offset: number) => {
    offsets.push(offset);
    return offset
      ? { items: [4], total: 4, hasMore: false }
      : { items: [1, 2, 3], total: 4, hasMore: true };
  };
  function Probe() { list = useInfiniteList('songs', load); return null; }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(Probe)); });
    assert.equal(list.nextOffset, 3);
    await act(async () => list.removeWhere(item => item === 2));
    assert.equal(list.nextOffset, 2);
    await act(async () => list.prepend([0]));
    assert.equal(list.nextOffset, 3);
    await act(async () => { list.loadMore(); });
    assert.deepEqual(offsets, [0, 3]);
  } finally { if (root) await act(async () => root.unmount()); }
});

test('removing a count-paged row cancels a pending page before changing its offset', async () => {
  let list!: InfiniteState<number>;
  let signal!: AbortSignal;
  let resolve!: (page: { items: number[]; total: number; hasMore: boolean; nextOffset: number }) => void;
  const load = (offset: number, current: AbortSignal) => {
    if (!offset) return Promise.resolve({ items: [1, 2, 3], total: 100, hasMore: true });
    signal = current;
    return new Promise<{ items: number[]; total: number; hasMore: boolean; nextOffset: number }>(done => { resolve = done; });
  };
  function Probe() { list = useInfiniteList('songs', load); return null; }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { list.loadMore(); });
    await act(async () => list.removeWhere(item => item === 2));
    assert.equal(signal.aborted, true);
    await act(async () => resolve({ items: [50], total: 100, hasMore: true, nextOffset: 100 }));
    assert.deepEqual(list.items, [1, 3]);
    assert.equal(list.nextOffset, 2);
    assert.equal(list.loadingMore, false);
  } finally { if (root) await act(async () => root.unmount()); }
});

test('editing provider-cursor rows refreshes aligned pages atomically and ignores stale reads', async () => {
  let list!: InfiniteState<number>;
  let songs = [1, 2, 3, 4];
  const offsets: number[] = [];
  let holdNext = true;
  let oldSignal!: AbortSignal;
  type Page = { items: number[]; total: number; hasMore: boolean; nextOffset: number };
  let releaseOld!: (page: Page) => void;
  const load = async (offset: number, signal: AbortSignal): Promise<Page> => {
    offsets.push(offset);
    assert.equal(offset % 2, 0, 'page-number providers require aligned offsets');
    if (offset && holdNext) {
      holdNext = false;
      oldSignal = signal;
      return new Promise(resolve => { releaseOld = resolve; });
    }
    return { items: songs.slice(offset, offset + 2), total: songs.length, hasMore: offset + 2 < songs.length, nextOffset: Math.min(offset + 2, songs.length) };
  };
  function Probe() { list = useInfiniteList('songs', load); return null; }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { list.loadMore(); });
    songs = [2, 3, 4];
    await act(async () => list.removeWhere(item => item === 1));
    assert.equal(oldSignal.aborted, true);
    assert.deepEqual(list.items, [2, 3]);
    assert.equal(list.nextOffset, 2);
    assert.equal(list.refreshing, false);
    await act(async () => releaseOld({ items: [3, 4], total: 4, hasMore: false, nextOffset: 4 }));
    assert.deepEqual(list.items, [2, 3]);
    await act(async () => { list.loadMore(); });
    assert.deepEqual(list.items, [2, 3, 4]);
    assert.deepEqual(offsets, [0, 2, 0, 2]);
    songs = [5, 2, 3, 4];
    await act(async () => list.prepend([5]));
    assert.deepEqual(list.items, songs);
    assert.deepEqual(offsets, [0, 2, 0, 2, 0, 2]);
  } finally { if (root) await act(async () => root.unmount()); }
});

test('provider-cursor refresh keeps visible rows and blocks paging until the prefix is replaced', async () => {
  let list!: InfiniteState<number>;
  let changed = false;
  let releaseReplacement!: (page: { items: number[]; total: number; hasMore: boolean; nextOffset: number }) => void;
  const replacement = new Promise<{ items: number[]; total: number; hasMore: boolean; nextOffset: number }>(resolve => {
    releaseReplacement = resolve;
  });
  const offsets: number[] = [];
  const load = async (offset: number) => {
    offsets.push(offset);
    if (changed && offset === 0) return replacement;
    return offset === 0
      ? { items: changed ? [2, 3] : [1, 2], total: changed ? 3 : 5, hasMore: true, nextOffset: 2 }
      : { items: changed ? [4] : [3, 4], total: changed ? 3 : 5, hasMore: !changed, nextOffset: changed ? 3 : 4 };
  };
  function Probe() { list = useInfiniteList('provider-list', load); return null; }
  let root!: ReactTestRenderer;
  let pending!: Promise<void>;
  try {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { list.loadMore(); });
    assert.deepEqual(list.items, [1, 2, 3, 4]);
    changed = true;
    await act(async () => { pending = list.refresh(); });
    assert.equal(list.refreshing, true);
    assert.deepEqual(list.items, [1, 2, 3, 4]);
    await act(async () => { list.loadMore(); });
    assert.deepEqual(offsets, [0, 2, 0], 'pagination cannot start during a prefix refresh');
    await act(async () => {
      releaseReplacement({ items: [2, 3], total: 3, hasMore: true, nextOffset: 2 });
      await pending;
    });
    assert.deepEqual(offsets, [0, 2, 0, 2]);
    assert.deepEqual(list.items, [2, 3, 4]);
    assert.equal(list.refreshing, false);
    assert.equal(list.loadingMore, false);
  } finally { if (root) await act(async () => root.unmount()); }
});

test('failed refresh keeps the old prefix but cannot resume from its stale cursor', async () => {
  let list!: InfiniteState<number>;
  const offsets: number[] = [];
  let edited = false;
  let fail = true;
  const load = async (offset: number) => {
    offsets.push(offset);
    if (edited && offset === 2 && fail) throw new Error('offline');
    const nextOffset = edited && offset === 2 ? 5 : offset + 2;
    return { items: [offset + Number(edited)], nextOffset, total: 7, hasMore: nextOffset < 7 };
  };
  function Probe() { list = useInfiniteList('songs', load); return null; }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => { list.loadMore(); });
    edited = true;
    await act(async () => list.refresh());
    assert.equal(list.refreshFailed, true);
    assert.equal(list.hasMore, true);
    await act(async () => { list.loadMore(); });
    assert.deepEqual(offsets, [0, 2, 0, 2]);
    assert.equal(list.error, 'offline');
    assert.deepEqual(list.items, [0, 2]);
    fail = false;
    await act(async () => list.retry());
    assert.equal(list.refreshFailed, false);
    assert.deepEqual(list.items, [1, 3]);
    await act(async () => { list.loadMore(); });
    assert.deepEqual(offsets, [0, 2, 0, 2, 0, 2, 5]);
  } finally { if (root) await act(async () => root.unmount()); }
});

test('a locator shares an in-flight page and can immediately follow an empty page cursor', async () => {
  let list!: InfiniteState<number>;
  const offsets: number[] = [];
  const load = async (offset: number) => {
    offsets.push(offset);
    return { items: offset === 50 ? [] : [offset], total: 101, hasMore: offset < 100, nextOffset: offset + 50 };
  };
  function Probe() { list = useInfiniteList('locator', load); return null; }
  let root!: ReactTestRenderer;
  try {
    await act(async () => { root = create(createElement(Probe)); });
    await act(async () => {
      const read = list.loadMore();
      assert.equal(list.loadMore(), read);
      assert.equal((await read)?.nextOffset, 100);
      assert.deepEqual((await list.loadMore())?.items, [100]);
    });
    assert.deepEqual(offsets, [0, 50, 100]);
    assert.deepEqual(list.items, [0, 100]);
  } finally { if (root) await act(async () => root.unmount()); }
});
