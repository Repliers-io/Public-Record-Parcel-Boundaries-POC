---
name: Leaflet drawer cleanup
description: Safe lifecycle rules for the embedded parcel-boundary Leaflet map in listing details.
---

Cancel scheduled Leaflet callbacks, such as deferred `invalidateSize`, before disposing an embedded map.

**Why:** A callback that runs after its map has been removed can access Leaflet's deleted map pane and trigger internal `_leaflet_pos` errors.

**How to apply:** Keep timer or animation handles in the map effect and clear them in its cleanup before calling `map.remove()`. Stop a Leaflet animation only when replacing an interaction or disposing a map, never unconditionally from a layer-render effect. Ignore no-op `moveend` viewport updates so they cannot rebuild layers in a render loop. Re-test rapid drawer switching after any lifecycle change.