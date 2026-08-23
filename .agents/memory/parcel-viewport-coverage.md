---
name: Parcel viewport coverage
description: Prevent incomplete parcel layers after a map pan.
---

Use the current map viewport polygon as the upstream parcel query’s spatial filter. Do not use the combined outer bounds of fetched parcel geometries as evidence that every part of the visible viewport has parcel data. Continue loading the available nearby pages, and refresh on modest viewport shifts.

**Why:** A small number of large or distant polygons can span a viewport’s outer edges while most of one side contains no loaded parcel boundaries. Upstream spatial filtering also reduces response size and paging.

**How to apply:** Serialize the visible west/north, east/north, east/south, and west/south corners in the provider’s map parameter. When optimizing parcel requests or cache behavior, only use coverage rules that preserve visible spatial completeness; retain paging until the API signals exhaustion or repeats results.