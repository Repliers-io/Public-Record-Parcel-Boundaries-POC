import { Router, type IRouter } from "express";
import { GetMapDataQueryParams, GetMapDataResponse } from "@workspace/api-zod";

const router: IRouter = Router();

const PARCEL_ZOOM_THRESHOLD = 16;
const PARCEL_PAGE_SIZE = 100;
const PARCEL_PAGE_COUNT = 5;
const PARCEL_MAX_PAGE_COUNT = 100;
const DEFAULT_LISTING_STYLE = "Single Family Residence";
const DEFAULT_LISTING_TYPE = "sale";
const REPLIERS_BASE_URL = "https://api.repliers.io";
const LISTING_FIELDS =
  "boardId,mlsNumber,map,class,status,listPrice,listDate,soldPrice,soldDate,updatedOn,address,lastStatus,details.numBathrooms,details.numBathroomsPlus,details.numBedrooms,details.numBedroomsPlus,details.propertyType,details.sqft,lot,images,imagesScore,imageInsights";
const PARCEL_FIELDS =
  "locationId,name,type,map,address,classification,subType,size,demographics,school,publicRecord";

type RepliersEnvelope = {
  listings?: unknown[];
  locations?: unknown[];
  results?: unknown[];
  data?: unknown[];
};
type Bounds = { west: number; south: number; east: number; north: number };

function unwrapCollection(payload: unknown, key: "listings" | "locations") {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const envelope = payload as RepliersEnvelope;
  if (Array.isArray(envelope[key])) return envelope[key];
  if (Array.isArray(envelope.results)) return envelope.results;
  if (Array.isArray(envelope.data)) return envelope.data;
  return [];
}

function geometryBounds(source: unknown): Bounds | null {
  const coordinates: number[][] = [];
  const collect = (value: unknown): void => {
    if (!Array.isArray(value)) return;
    if (value.length >= 2 && typeof value[0] === "number" && typeof value[1] === "number") {
      coordinates.push(value as number[]);
      return;
    }
    value.forEach(collect);
  };
  collect(source);
  if (coordinates.length === 0) return null;
  const longitudes = coordinates.map(([longitude]) => longitude);
  const latitudes = coordinates.map(([, latitude]) => latitude);
  return {
    west: Math.min(...longitudes),
    south: Math.min(...latitudes),
    east: Math.max(...longitudes),
    north: Math.max(...latitudes),
  };
}

function combinedParcelBounds(parcels: unknown[]): Bounds | null {
  return parcels.reduce<Bounds | null>((combined, parcel) => {
    if (!parcel || typeof parcel !== "object") return combined;
    const map = (parcel as Record<string, unknown>).map;
    const boundary = map && typeof map === "object"
      ? (map as Record<string, unknown>).boundary
      : undefined;
    const bounds = geometryBounds(boundary);
    if (!bounds) return combined;
    if (!combined) return bounds;
    return {
      west: Math.min(combined.west, bounds.west),
      south: Math.min(combined.south, bounds.south),
      east: Math.max(combined.east, bounds.east),
      north: Math.max(combined.north, bounds.north),
    };
  }, null);
}

function parcelsReachMapBounds(parcels: unknown[], mapBounds: Bounds): boolean {
  const parcelBounds = combinedParcelBounds(parcels);
  return Boolean(
    parcelBounds &&
    parcelBounds.west <= mapBounds.west &&
    parcelBounds.south <= mapBounds.south &&
    parcelBounds.east >= mapBounds.east &&
    parcelBounds.north >= mapBounds.north,
  );
}

function dedupeParcels(parcels: unknown[]): unknown[] {
  const seen = new Set<string>();
  return parcels.filter((parcel, index) => {
    if (!parcel || typeof parcel !== "object") return false;
    const record = parcel as Record<string, unknown>;
    const key = String(record.locationId ?? record.id ?? record.parcelId ?? `parcel-${index}`);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function fetchParcelPages({
  lat,
  long,
  mapBounds,
  apiKey,
}: {
  lat: number;
  long: number;
  mapBounds: Bounds;
  apiKey: string;
}): Promise<unknown[]> {
  const fetchPage = (pageNum: number) =>
    fetchRepliers(
      `/locations?lat=${lat}&long=${long}&source=PublicRecord&fields=${PARCEL_FIELDS}&resultsPerPage=${PARCEL_PAGE_SIZE}&pageNum=${pageNum}`,
      apiKey,
    );

  const initialPages = await Promise.all(
    Array.from({ length: PARCEL_PAGE_COUNT }, (_, index) => fetchPage(index + 1)),
  );
  const parcels = initialPages.flatMap((page) => unwrapCollection(page, "locations"));

  if (parcelsReachMapBounds(parcels, mapBounds)) {
    return dedupeParcels(parcels);
  }

  for (let pageNum = PARCEL_PAGE_COUNT + 1; pageNum <= PARCEL_MAX_PAGE_COUNT; pageNum += 1) {
    const page = unwrapCollection(await fetchPage(pageNum), "locations");
    const uniqueCountBeforePage = dedupeParcels(parcels).length;
    parcels.push(...page);
    if (
      parcelsReachMapBounds(parcels, mapBounds) ||
      page.length === 0 ||
      dedupeParcels(parcels).length === uniqueCountBeforePage
    ) break;
  }

  return dedupeParcels(parcels);
}

function buildHeaders(apiKey: string): Record<string, string> {
  return {
    Accept: "application/json",
    "REPLIERS-API-KEY": apiKey,
    Authorization: `Bearer ${apiKey}`,
    "X-Api-Key": apiKey,
  };
}

async function fetchRepliers(path: string, apiKey: string): Promise<unknown> {
  const response = await fetch(`${REPLIERS_BASE_URL}${path}`, {
    headers: buildHeaders(apiKey),
    signal: AbortSignal.timeout(12_000),
  });

  if (!response.ok) {
    throw new Error(`Repliers returned ${response.status}`);
  }

  return response.json();
}

router.get("/map-data", async (req, res): Promise<void> => {
  const parsed = GetMapDataQueryParams.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }

  const apiKey = process.env.REPLIERS_API_KEY;
  if (!apiKey) {
    req.log.error("REPLIERS_API_KEY is not configured");
    res.status(502).json({ error: "Property data service is not configured" });
    return;
  }

  const { lat, long, west, south, east, north, zoom } = parsed.data;
  const listingsMap = JSON.stringify([
    [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ],
  ]);
  const listingParams = new URLSearchParams({
    fields: LISTING_FIELDS,
    map: listingsMap,
    style: DEFAULT_LISTING_STYLE,
    type: DEFAULT_LISTING_TYPE,
  });

  try {
    const listingsPromise = fetchRepliers(
      `/listings?${listingParams.toString()}`,
      apiKey,
    );
    const parcelsPromise =
      zoom >= PARCEL_ZOOM_THRESHOLD
        ? fetchParcelPages({
            lat,
            long,
            mapBounds: { west, south, east, north },
            apiKey,
          })
        : Promise.resolve([]);

    const [listingsPayload, parcelsPayload] = await Promise.all([
      listingsPromise,
      parcelsPromise,
    ]);

    const response = GetMapDataResponse.parse({
      listings: unwrapCollection(listingsPayload, "listings"),
      parcels: unwrapCollection(parcelsPayload, "locations"),
      parcelsEnabled: zoom >= PARCEL_ZOOM_THRESHOLD,
      parcelZoomThreshold: PARCEL_ZOOM_THRESHOLD,
      fetchedAt: new Date().toISOString(),
    });

    res.json(response);
  } catch (error) {
    req.log.error({ err: error }, "Failed to fetch map data from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;