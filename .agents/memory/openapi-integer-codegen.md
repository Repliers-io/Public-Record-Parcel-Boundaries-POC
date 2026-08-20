---
name: OpenAPI integer codegen
description: Compatibility constraint for numeric OpenAPI fields in the generated Zod validators.
---

Use `type: number` rather than `type: integer` in this workspace's OpenAPI schemas when generated Zod validators are required, then validate whole-number constraints in the route.

**Why:** The installed generator emits `zod.int()` for OpenAPI integer fields, but the installed Zod version does not provide that API, which breaks the library typecheck.

**How to apply:** For pagination and similar fields, declare a number in the spec and use `Number.isInteger(...)` plus the relevant range check in the server handler.