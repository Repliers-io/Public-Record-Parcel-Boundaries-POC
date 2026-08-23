---
name: Repliers listing detail field selection
description: Use the field-limited listings search for compact inspector data and protect public-record matching.
---

For compact Repliers listing-inspector payloads, query the listing search endpoint with an exact MLS number and board rather than relying on the expanded single-listing response.

**Why:** The dedicated single-listing endpoint returns an expanded record even when a regular field-selection list is supplied, while the listing search endpoint honors the selected fields. Public-record boundary lookups can return more than one overlapping record, so one result cannot be assumed to belong uniquely to the listing.

**How to apply:** When listing details need public-record context, query locations from the verified listing coordinates and present every matching record distinctly. Treat client-supplied map coordinates only as a concurrent optimization; validate them against the returned listing before using their result.