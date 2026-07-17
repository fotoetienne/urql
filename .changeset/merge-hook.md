---
'@urql/exchange-graphcache': minor
---

Add an opt-in `merge` config to the `cacheExchange`: a map of typenames (with a `'*'` fallback) to `RecordMerger` functions that run for each keyable entity right before its fields are written. A merger may reject the incoming record (keep the existing one), return a merged record to write instead, or accept the incoming record as-is. This is a low-level hook for resolving write conflicts, for example version-based last-writer-wins so that out-of-order subscription events or stale paginated results can't overwrite newer data. The hook reads the record relative to the write's own cache layer (skipping higher-priority layers), so it stays correct under out-of-order and concurrent writes. It's fully backward compatible: when `merge` is unset, write behavior is unchanged, and optimistic writes always bypass the hook.
