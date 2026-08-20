---
name: Map renderer compatibility
description: The public-record map prioritizes a non-WebGL renderer in Replit previews.
---

Use the Leaflet raster map as the primary renderer for the public-record map preview; retain MapLibre only as an optional capability for an environment that can reliably provide WebGL.

**Why:** Replit's preview browser can fail to create a WebGL context, leaving a MapLibre-only map blank despite correct application code. The map must remain usable in that runtime.

**How to apply:** Preserve the Leaflet-first path and its independent OpenStreetMap base tiles beneath Mapbox tiles when changing the map experience. Do not require WebGL for the default preview.