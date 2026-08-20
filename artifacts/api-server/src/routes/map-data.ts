import { Router, type IRouter } from "express";
import { GetMapDataQueryParams, GetMapDataResponse } from "@workspace/api-zod";

const router: IRouter = Router();

const PARCEL_ZOOM_THRESHOLD = 16;
const PARCEL_PAGE_SIZE = 100;
const PARCEL_PAGE_COUNT = 5;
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

function unwrapCollection(payload: unknown, key: "listings" | "locations") {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const envelope = payload as RepliersEnvelope;
  if (Array.isArray(envelope[key])) return envelope[key];
  if (Array.isArray(envelope.results)) return envelope.results;
  if (Array.isArray(envelope.data)) return envelope.data;
  return [];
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
        ? Promise.all(
            Array.from({ length: PARCEL_PAGE_COUNT }, (_, index) =>
              fetchRepliers(
                `/locations?lat=${lat}&long=${long}&source=PublicRecord&fields=${PARCEL_FIELDS}&resultsPerPage=${PARCEL_PAGE_SIZE}&pageNum=${index + 1}`,
                apiKey,
              ),
            ),
          )
        : Promise.resolve([]);

    const [listingsPayload, parcelPages] = await Promise.all([
      listingsPromise,
      parcelsPromise,
    ]);
    const parcelsPayload = Array.isArray(parcelPages)
      ? parcelPages.flatMap((page) => unwrapCollection(page, "locations"))
      : [];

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