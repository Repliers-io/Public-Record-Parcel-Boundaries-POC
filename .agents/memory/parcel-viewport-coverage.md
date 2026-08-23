---
name: Parcel viewport coverage
description: Prevent incomplete parcel layers after a map pan.
---

Use the current map viewport polygon as the upstream parcel query’s spatial filter. Do not use the combined outer bounds of fetched parcel geometries as evidence that every part of the visible viewport has parcel data. Continue loading the available nearby pages, and refresh on modest viewport shifts. Treat a viewport as drawable only after a request for that exact coverage finishes; cached parcels from a tighter prior view are not proof that a broader view is complete.

**Why:** A small number of large or distant polygons can span a viewport’s outer edges while most of one side contains no loaded parcel boundaries. Upstream spatial filtering also reduces response size and paging.

**How to apply:** Keep parcel boundaries disabled through 16.0Z and enable them at 17.0Z. Serialize the visible west/north, east/north, east/south, and west/south corners in the provider’s map parameter. Refresh the parcel layer whenever its visible zoom changes, even with a stationary center. Fetch pages in small concurrent batches and commit the merged set once; Repliers reports an out-of-range page as HTTP 400, which the parcel route normalizes to an empty page so it can signal normal exhaustion. Record completed viewport coverage only after all parcel pages finish, and show boundaries only when the current visible viewport is contained by that completed coverage. When optimizing requests or cache behavior, only use coverage rules that preserve visible spatial completeness; retain paging until the API signals exhaustion or repeats results.