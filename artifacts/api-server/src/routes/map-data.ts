import { Router, type IRouter } from "express";
import { GetMapDataQueryParams, GetMapDataResponse } from "@workspace/api-zod";

const router: IRouter = Router();
const PARCEL_ZOOM_THRESHOLD = 17;
const DEFAULT_LISTING_STYLE = "Single Family Residence";
const DEFAULT_LISTING_TYPE = "sale";
const REPLIERS_BASE_URL = "https://api.repliers.io";
const LISTING_FIELDS =
  "boardId,mlsNumber,map,class,status,listPrice,listDate,soldPrice,soldDate,updatedOn,address,lastStatus,details.numBathrooms,details.numBathroomsPlus,details.numBedrooms,details.numBedroomsPlus,details.propertyType,details.sqft,lot,images,imagesScore,imageInsights";

type RepliersEnvelope = {
  listings?: unknown[];
  results?: unknown[];
  data?: unknown[];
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

  const { west, south, east, north, zoom } = parsed.data;
  const listingParams = new URLSearchParams({
    fields: LISTING_FIELDS,
    map: JSON.stringify([[[west, north], [east, north], [east, south], [west, south]]]),
    style: DEFAULT_LISTING_STYLE,
    type: DEFAULT_LISTING_TYPE,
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

    res.json(GetMapDataResponse.parse({
      listings: unwrapListings(await response.json()),
      parcels: [],
      parcelsEnabled: zoom >= PARCEL_ZOOM_THRESHOLD,
      parcelZoomThreshold: PARCEL_ZOOM_THRESHOLD,
      fetchedAt: new Date().toISOString(),
    }));
  } catch (error) {
    req.log.error({ err: error }, "Failed to fetch listings from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;