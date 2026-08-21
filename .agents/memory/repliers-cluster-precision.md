---
name: Repliers cluster precision
description: The clusterPrecision parameter is mandatory for useful clustering; the reference formula and zoom threshold used in this project.
---

## The rule
Always send `clusterPrecision = Math.round(zoom + 2)` alongside `cluster=true`. Without it Repliers returns a single cluster covering the entire map regardless of zoom level.

**Why:** Repliers uses geohash-based server-side clustering. `clusterPrecision` controls the geohash depth (granularity). The reference implementation (dev-playgrounds) derives it as `Math.round(position.zoom + 2)`, producing finer clusters at higher zoom. Omitting it defaults to a very coarse precision that collapses thousands of listings into one point.

**How to apply:**
- `CLUSTER_ZOOM_THRESHOLD = 13` — below this zoom, send `cluster=true` + `clusterPrecision`.
- Above this threshold, omit both and return individual listings.
- Cluster bubble sizing follows the reference: `size = 20 + label.length * 4` px (proportional to digit count of the count string), applied inline via `style` on the divIcon HTML element.
- Cluster click → `map.flyToBounds([[south, west], [north, east]], { padding: [48, 48] })`.
- The `bounds` from the Repliers response uses `top_left` / `bottom_right` with lat/lng; normalise to `{ north, south, east, west }` in the API server before returning to the client.
