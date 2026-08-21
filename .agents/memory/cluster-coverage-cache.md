---
name: Cluster vs listing coverage cache
description: The requestViewport / coverageRef coverage system must distinguish cluster-mode from listing-mode responses, and must never cache cluster coverage.
---

## The rule
Coverage caching (coverageRef) must **never** be used in cluster mode. Cluster and listing responses carry different data shapes — using a cluster-mode coverage entry to satisfy a listing-mode viewport check (or vice versa) leaves the map blank.

**Why:** When the user zooms in past the cluster threshold, the coverage check found a prior cluster-mode entry covering the same area and skipped the listing fetch. `mapQuery.data` stayed as the cluster response (clusters array, empty listings), so individual pins never appeared. Zooming back out had the symmetric problem.

**How to apply:**
- `DataCoverage` carries a `clusteringEnabled: boolean` field.
- In listing mode, the coverage check filters to `!coverage.clusteringEnabled` entries only.
- In cluster mode, coverage caching is **bypassed entirely** — cluster layout changes with every `clusterPrecision` value, so cached bounds are meaningless. Use `prevClusteringRef` (tracks last rendered mode) and `lastClusterViewportRef` (tracks last cluster request viewport) instead.
- Force a fresh cluster fetch whenever: mode just flipped, OR centre moved > 0.04°, OR zoom shifted > 0.5 levels.
- `prevClusteringRef.current` is initialised to `DEFAULT_VIEWPORT.zoom < CLUSTER_ZOOM_THRESHOLD` so the very first render doesn't spuriously trigger a mode-flip.
