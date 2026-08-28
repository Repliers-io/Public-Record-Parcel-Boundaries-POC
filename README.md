# Public Record Map

An interactive real-estate map that combines MLS listings with public-record parcel boundaries. Explore properties geographically, filter listings, inspect parcel geometry, and compare listing and public-record information in one view.

![Parcel-level map view](attached_assets/Screenshot_2026-08-28_at_1.49.55_PM_1787939410454.png)

## What it does

- Displays active MLS listings as price markers on an interactive map.
- Shows sold or unavailable listings when parcel-level exploration is enabled.
- Loads public-record parcel boundaries as the map moves and zooms.
- Prefers the MLS listing when a listing coordinate falls inside a parcel.
- Opens a detail drawer with listing information, photos, coordinates, parcel identifiers, and public-record matches.
- Calculates approximate lot square footage from parcel geometry.
- Supports address and parcel search with autocomplete.
- Filters listings by style, bedrooms, bathrooms, and price range.
- Uses clustering at broad zoom levels and detailed listing/parcel layers at closer zoom levels.
- Uses focused API field selections and viewport-aware caching to limit upstream requests.

## Tech stack

- React 19 and TypeScript
- Vite
- Leaflet and MapLibre GL
- Tailwind CSS
- TanStack React Query
- Express 5
- PostgreSQL and Drizzle ORM
- Zod and Orval-generated API clients
- pnpm workspaces

## Repository layout

```text
artifacts/
  api-server/          Express API service
  public-record-map/   React/Vite web application
  mockup-sandbox/      Component preview tooling

lib/
  api-spec/            OpenAPI source of truth and code generation
  api-client-react/    Generated React Query client
  api-zod/             Generated Zod schemas
  db/                  Shared PostgreSQL/Drizzle package

scripts/               Workspace utility scripts
screenshots/           README and product screenshots
```

## Requirements

- Node.js 24+
- pnpm 10+
- A Repliers API key for MLS and public-record data
- A PostgreSQL connection string for the shared database package and schema commands
- An optional Mapbox access token for the Mapbox-backed map renderer

## Configuration

Set environment variables through your deployment platform or a local, untracked environment file. Never commit secrets.

| Variable | Required | Purpose |
| --- | --- | --- |
| `REPLIERS_API_KEY` | Yes | Server-side authentication for MLS, parcel, autocomplete, and listing filter requests |
| `DATABASE_URL` | For database tooling | PostgreSQL connection string used by the shared Drizzle package |
| `MAPBOX_ACCESS_TOKEN` | Optional | Mapbox token passed to the web build; the app can use its Leaflet renderer without it |
| `PORT` | Service runtime | Port supplied to the API or web service |
| `BASE_PATH` | Web runtime | Vite base path; use `/` for a root-hosted local app |

`REPLIERS_API_KEY` is read only by the API server. The browser uses relative `/api` URLs, so upstream credentials are not sent to the client.

## Development

Install dependencies from the repository root:

```bash
pnpm install
```

### Replit

The repository includes configured workflows for the web and API services:

```bash
pnpm --filter @workspace/api-server run dev
pnpm --filter @workspace/public-record-map run dev
```

The web artifact runs on port `21474`, and the API service runs on port `8080`. Replit routes the `/api` path to the API service.

### Outside Replit

Run the API and web services separately with the required runtime variables:

```bash
PORT=8080 pnpm --filter @workspace/api-server run dev
PORT=21474 BASE_PATH=/ pnpm --filter @workspace/public-record-map run dev
```

The web application calls `/api` using same-origin relative URLs. When running outside Replit, put both services behind a reverse proxy or gateway that sends `/api/*` to port `8080` and web traffic to port `21474`.

## Useful commands

Run these commands from the repository root:

```bash
# Typecheck shared libraries and all workspace artifacts
pnpm run typecheck

# Typecheck and build all packages
pnpm run build

# Typecheck only the web application
pnpm --filter @workspace/public-record-map run typecheck

# Build the web application
pnpm --filter @workspace/public-record-map run build

# Typecheck only the API server
pnpm --filter @workspace/api-server run typecheck

# Regenerate the API client and Zod schemas after changing the OpenAPI spec
pnpm --filter @workspace/api-spec run codegen

# Push database schema changes in development
pnpm --filter @workspace/db run push
```

## API

The API is mounted under `/api`. Its contract is defined in [`lib/api-spec/openapi.yaml`](lib/api-spec/openapi.yaml).

| Endpoint | Description |
| --- | --- |
| `GET /api/healthz` | Service health check |
| `GET /api/autocomplete` | Address and parcel search suggestions |
| `GET /api/listing-filter-options` | Available listing styles and filter metadata |
| `GET /api/map-data` | Viewport listings and nearby public-record parcel data |
| `GET /api/listing-details` | Focused MLS detail lookup plus matching public-record locations |
| `GET /api/sold-listings` | Sold or unavailable listings for a viewport |
| `GET /api/parcel-data` | Lightweight, paginated parcel geometry data |
| `GET /api/parcel-details` | Full public-record detail for a parcel |

When the OpenAPI contract changes, regenerate the derived packages rather than editing generated files directly:

```bash
pnpm --filter @workspace/api-spec run codegen
```

## Architecture notes

1. The browser requests the API through relative `/api` paths.
2. The Express service validates query parameters with generated Zod schemas.
3. The API server keeps the Repliers credential server-side and requests only the fields needed by each view.
4. The map uses viewport bounds, zoom thresholds, clustering, and coverage tracking to control listing and parcel loading.
5. Parcel geometry is normalized, deduplicated, and used for listing-to-parcel containment checks in the browser.

## Data and attribution

Listing and public-record data are supplied by Repliers and are subject to the applicable provider terms. Map tiles and geographic map data may include Mapbox and OpenStreetMap attribution shown in the application. This project is intended for exploration and development; verify information with the appropriate official sources before making decisions.

## License

This repository is licensed under the MIT License.