import { Router, type IRouter } from "express";
import { GetMapDataQueryParams, GetMapDataResponse } from "@workspace/api-zod";

const router: IRouter = Router();
const PARCEL_ZOOM_THRESHOLD = 17;
// Below this zoom level, request server-side clusters instead of individual listings
const CLUSTER_ZOOM_THRESHOLD = 15;
const DEFAULT_LISTING_TYPE = "sale";
const REPLIERS_BASE_URL = "https://api.repliers.io";
const MAP_LISTING_FIELDS = [
  "boardId",
  "mlsNumber",
  "map.latitude",
  "map.longitude",
  "status",
  "lastStatus",
  "listPrice",
  "soldPrice",
  "address.streetNumber",
  "address.unitNumber",
  "address.streetName",
  "address.streetSuffix",
  "address.city",
  "address.state",
  "address.zip",
  "details.numBathrooms",
  "details.numBathroomsPlus",
  "details.numBedrooms",
  "details.numBedroomsPlus",
  "details.style",
  "details.sqft",
].join(",");

type RepliersEnvelope = {
  listings?: unknown[];
  results?: unknown[];
  data?: unknown[];
};

type RepliersClusterLocation = { latitude: number; longitude: number };
type RepliersCluster = {
  count: number;
  location: RepliersClusterLocation;
  bounds: {
    top_left: RepliersClusterLocation;
    bottom_right: RepliersClusterLocation;
  };
};
type RepliersClusterEnvelope = {
  aggregates?: {
    map?: {
      clusters?: RepliersCluster[];
    };
  };
};

function unwrapListings(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const envelope = payload as RepliersEnvelope;
  return envelope.listings ?? envelope.results ?? envelope.data ?? [];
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

  const { west, south, east, north, zoom, style, minBedrooms, minBaths, minPrice, maxPrice } = parsed.data;
  if (minPrice !== undefined && maxPrice !== undefined && maxPrice > 0 && minPrice > maxPrice) {
    res.status(400).json({ error: "minPrice cannot be greater than maxPrice" });
    return;
  }
  const clusteringEnabled = zoom < CLUSTER_ZOOM_THRESHOLD;
  // Match the reference: clusterPrecision = round(zoom + 2), controls cluster granularity
  const clusterPrecision = Math.round(zoom + 2);
  const mapBounds = JSON.stringify([[[west, north], [east, north], [east, south], [west, south]]]);
  const listingParams = new URLSearchParams({
    fields: MAP_LISTING_FIELDS,
    map: mapBounds,
    type: DEFAULT_LISTING_TYPE,
    ...(style ? { style } : {}),
    ...(minBedrooms !== undefined ? { minBeds: String(minBedrooms) } : {}),
    ...(minBaths !== undefined ? { minBaths: String(minBaths) } : {}),
    ...(minPrice !== undefined ? { minPrice: String(minPrice) } : {}),
    ...(maxPrice !== undefined && maxPrice > 0 ? { maxPrice: String(maxPrice) } : {}),
    ...(clusteringEnabled ? {
      cluster: "true",
      clusterPrecision: String(clusterPrecision),
    } : {}),
  });

  try {
    const response = await fetch(`${REPLIERS_BASE_URL}/listings?${listingParams.toString()}`, {
      headers: {
        Accept: "application/json",
        "REPLIERS-API-KEY": apiKey,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Repliers returned ${response.status}`);

    const payload = await response.json() as RepliersClusterEnvelope;

    // Extract server-side clusters when in cluster mode
    const rawClusters: RepliersCluster[] = clusteringEnabled
      ? (payload?.aggregates?.map?.clusters ?? [])
      : [];

    const clusters = rawClusters.map((c) => ({
      count: c.count,
      lat: c.location.latitude,
      lng: c.location.longitude,
      bounds: {
        north: Math.max(c.bounds.top_left.latitude, c.bounds.bottom_right.latitude),
        south: Math.min(c.bounds.top_left.latitude, c.bounds.bottom_right.latitude),
        east: Math.max(c.bounds.top_left.longitude, c.bounds.bottom_right.longitude),
        west: Math.min(c.bounds.top_left.longitude, c.bounds.bottom_right.longitude),
      },
    }));

    res.json(GetMapDataResponse.parse({
      listings: clusteringEnabled ? [] : unwrapListings(payload),
      clusters,
      parcels: [],
      parcelsEnabled: zoom >= PARCEL_ZOOM_THRESHOLD,
      clusteringEnabled,
      clusterZoomThreshold: CLUSTER_ZOOM_THRESHOLD,
      parcelZoomThreshold: PARCEL_ZOOM_THRESHOLD,
      fetchedAt: new Date().toISOString(),
    }));
  } catch (error) {
    req.log.error({ err: error }, "Failed to fetch listings from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;