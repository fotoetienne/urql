import { gql } from '@urql/core';
import { vi, expect, it, beforeEach, describe } from 'vitest';

import { __initAnd_write as write, _write } from './write';
import * as InMemoryData from '../store/data';
import { Store } from '../store/store';

const POST_QUERY = gql`
  query post {
    post {
      id
      version
      title
      __typename
    }
  }
`;

const COUNTER_QUERY = gql`
  query counter {
    counter {
      id
      count
      __typename
    }
  }
`;

/** Reads a record from the base data (top-of-stack, no active layer). */
const readBase = (store: Store, entityKey: string, fieldKey: string) => {
  InMemoryData.initDataState('read', store.data, null);
  const value = InMemoryData.readRecord(entityKey, fieldKey);
  InMemoryData.clearDataState();
  return value;
};

const writePost = (
  store: Store,
  post: { id: string; version: number; title: string },
  key?: number
) =>
  write(
    store,
    { query: POST_QUERY },
    {
      __typename: 'Query',
      post: { __typename: 'Post', ...post },
    },
    undefined,
    key
  );

describe('record merge hook', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {
      /*noop*/
    });
    vi.spyOn(console, 'error').mockImplementation(() => {
      /*noop*/
    });
  });

  it('rejects an incoming record with a lower-or-equal version', () => {
    const store = new Store({
      merge: {
        Post: (existing, incoming) =>
          !existing ||
          (incoming.version as number) > (existing.version as number),
      },
    });

    writePost(store, { id: '1', version: 2, title: 'B' });
    // A late, lower-versioned update must be rejected.
    writePost(store, { id: '1', version: 1, title: 'A' });

    expect(readBase(store, 'Post:1', 'version')).toBe(2);
    expect(readBase(store, 'Post:1', 'title')).toBe('B');

    // An equal-versioned update must also be rejected.
    writePost(store, { id: '1', version: 2, title: 'C' });
    expect(readBase(store, 'Post:1', 'title')).toBe('B');

    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('replaces the record when the incoming version is strictly greater', () => {
    const store = new Store({
      merge: {
        Post: (existing, incoming) =>
          !existing ||
          (incoming.version as number) > (existing.version as number),
      },
    });

    writePost(store, { id: '1', version: 1, title: 'A' });
    writePost(store, { id: '1', version: 2, title: 'B' });

    expect(readBase(store, 'Post:1', 'version')).toBe(2);
    expect(readBase(store, 'Post:1', 'title')).toBe('B');
  });

  it('applies the `*` fallback merger when no type-specific merger exists', () => {
    const store = new Store({
      merge: {
        '*': (existing, incoming) =>
          !existing ||
          (incoming.version as number) > (existing.version as number),
      },
    });

    writePost(store, { id: '1', version: 2, title: 'B' });
    writePost(store, { id: '1', version: 1, title: 'A' });

    expect(readBase(store, 'Post:1', 'version')).toBe(2);
    expect(readBase(store, 'Post:1', 'title')).toBe('B');
  });

  it('passes correct RecordMergeInfo to the merger', () => {
    // `existing` and `info.readExisting` read from live cache state, so they
    // must be inspected inside the merger (during the write), not afterwards.
    let captured: any;
    const store = new Store({
      merge: {
        Post: (existing, incoming, info) => {
          captured = {
            existing: existing ? { version: existing.version } : undefined,
            readExistingVersion: info.readExisting('version'),
            typename: info.typename,
            entityKey: info.entityKey,
            operation: info.operation,
            optimistic: info.optimistic,
          };
          return incoming;
        },
      },
    });

    writePost(store, { id: '1', version: 1, title: 'A' });
    expect(captured.typename).toBe('Post');
    expect(captured.entityKey).toBe('Post:1');
    expect(captured.operation).toBe('query');
    expect(captured.optimistic).toBe(false);
    // First write: nothing exists below this layer yet.
    expect(captured.existing).toBeUndefined();
    expect(captured.readExistingVersion).toBeUndefined();

    // Second write: `existing` is provided and `readExisting` reads it too.
    writePost(store, { id: '1', version: 2, title: 'B' });
    expect(captured.existing).toEqual({ version: 1 });
    expect(captured.readExistingVersion).toBe(1);
  });

  it('exposes the operation kind on RecordMergeInfo', () => {
    let operation: string | undefined;
    const store = new Store({
      merge: {
        Post: (_existing, incoming, info) => {
          operation = info.operation;
          return incoming;
        },
      },
    });

    const SUB = gql`
      subscription {
        post {
          id
          version
          title
          __typename
        }
      }
    `;

    write(
      store,
      { query: SUB },
      {
        __typename: 'Subscription',
        post: { __typename: 'Post', id: '1', version: 1, title: 'A' },
      }
    );

    expect(operation).toBe('subscription');
  });

  it('writes a merged record returned by the merger', () => {
    const store = new Store({
      merge: {
        Counter: (existing, incoming) => ({
          ...incoming,
          count:
            (existing ? Number(existing.count) : 0) + Number(incoming.count),
        }),
      },
    });

    const writeCounter = (count: number) =>
      write(
        store,
        { query: COUNTER_QUERY },
        {
          __typename: 'Query',
          counter: { __typename: 'Counter', id: '1', count },
        }
      );

    writeCounter(5);
    expect(readBase(store, 'Counter:1', 'count')).toBe(5);
    writeCounter(3);
    expect(readBase(store, 'Counter:1', 'count')).toBe(8);
  });

  it('never rejects optimistic writes', () => {
    // This merger accepts creates but rejects every update.
    const store = new Store({ merge: { Post: existing => !existing } });

    // Seed a base record.
    writePost(store, { id: '1', version: 1, title: 'A' });
    expect(readBase(store, 'Post:1', 'version')).toBe(1);

    // A non-optimistic update is rejected (proves the merger is active).
    writePost(store, { id: '1', version: 2, title: 'B' });
    expect(readBase(store, 'Post:1', 'version')).toBe(1);

    // An optimistic update of the same entity must bypass the merger.
    InMemoryData.initDataState('write', store.data, 1, true);
    _write(
      store,
      { query: POST_QUERY },
      {
        __typename: 'Query',
        post: { __typename: 'Post', id: '1', version: 99, title: 'OPT' },
      }
    );
    InMemoryData.clearDataState();

    // Top-of-stack read sees the optimistic value: it was not rejected.
    InMemoryData.initDataState('read', store.data, null);
    expect(InMemoryData.readRecord('Post:1', 'version')).toBe(99);
    InMemoryData.clearDataState();
  });

  it('is a no-op and matches default behavior when `merge` is unset', () => {
    const withoutMerge = new Store();

    writePost(withoutMerge, { id: '1', version: 2, title: 'B' });
    // Without a merger, a later (lower-versioned) write overwrites normally.
    writePost(withoutMerge, { id: '1', version: 1, title: 'A' });

    expect(readBase(withoutMerge, 'Post:1', 'version')).toBe(1);
    expect(readBase(withoutMerge, 'Post:1', 'title')).toBe('A');

    expect(console.warn).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  describe('commutativity across concurrent layers', () => {
    const merger = {
      Post: (existing: any, incoming: any) =>
        !existing || (incoming.version as number) > existing.version,
    };

    it('converges to the highest version regardless of arrival order', () => {
      // Newer event (v2) arrives before the older one (v1).
      const storeA = new Store({ merge: merger });
      InMemoryData.reserveLayer(storeA.data, 1);
      InMemoryData.reserveLayer(storeA.data, 2);
      writePost(storeA, { id: '1', version: 2, title: 'B' }, 2);
      writePost(storeA, { id: '1', version: 1, title: 'A' }, 1);
      expect(readBase(storeA, 'Post:1', 'version')).toBe(2);
      expect(readBase(storeA, 'Post:1', 'title')).toBe('B');

      // Older event (v1) arrives before the newer one (v2).
      const storeB = new Store({ merge: merger });
      InMemoryData.reserveLayer(storeB.data, 1);
      InMemoryData.reserveLayer(storeB.data, 2);
      writePost(storeB, { id: '1', version: 1, title: 'A' }, 1);
      writePost(storeB, { id: '1', version: 2, title: 'B' }, 2);
      expect(readBase(storeB, 'Post:1', 'version')).toBe(2);
      expect(readBase(storeB, 'Post:1', 'title')).toBe('B');
    });

    it('reads relative to its own layer, not the top of the stack (#3526)', () => {
      const store = new Store({ merge: merger });
      // Two concurrent operations: layer 2 is higher-priority than layer 1.
      InMemoryData.reserveLayer(store.data, 1);
      InMemoryData.reserveLayer(store.data, 2);

      // The higher-priority layer (2) receives v2. Because the lower layer (1)
      // hasn't been written yet, this doesn't squash and v2 stays in layer 2.
      InMemoryData.initDataState('write', store.data, 2);
      _write(
        store,
        { query: POST_QUERY },
        {
          __typename: 'Query',
          post: { __typename: 'Post', id: '1', version: 2, title: 'B' },
        }
      );
      InMemoryData.clearDataState();

      // Now enter a write targeting the lower layer (1) and compare reads:
      // - `readRecord` (getNode) returns the top-of-stack value, v2, which is
      //   exactly the stale read behind urql#3526.
      // - `readLayerRecord` anchors at layer 1 and skips the higher layer 2,
      //   so it correctly reports that nothing exists below this write yet.
      InMemoryData.initDataState('write', store.data, 1);
      const topOfStack = InMemoryData.readRecord('Post:1', 'version');
      const layerRelative = InMemoryData.readLayerRecord('Post:1', 'version');
      InMemoryData.clearDataState();

      expect(topOfStack).toBe(2);
      expect(layerRelative).toBeUndefined();
    });
  });
});
