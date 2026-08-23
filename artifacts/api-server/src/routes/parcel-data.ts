import { Router, type IRouter } from "express";
import {
  GetParcelDataQueryParams,
  GetParcelDataResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();
const REPLIERS_BASE_URL = "https://api.repliers.io";
const PARCEL_PAGE_SIZE = 300;
const PARCEL_FIELDS = "locationId,name,map.latitude,map.longitude,map.geometryType,map.boundary";

function unwrapLocations(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const record = payload as Record<string, unknown>;
  return Array.isArray(record.locations)
    ? record.locations
    : Array.isArray(record.results)
      ? record.results
      : Array.isArray(record.data)
        ? record.data
        : [];
}

router.get("/parcel-data", async (req, res): Promise<void> => {
  const query = GetParcelDataQueryParams.safeParse(req.query);
  if (!query.success || !Number.isInteger(query.data?.pageNum) || query.data.pageNum < 1) {
    res.status(400).json({ error: query.success ? "pageNum must be a positive whole number" : query.error.message });
    return;
  }

  const apiKey = process.env.REPLIERS_API_KEY;
  if (!apiKey) {
    req.log.error("REPLIERS_API_KEY is not configured");
    res.status(502).json({ error: "Property data service is not configured" });
    return;
  }

  const { lat, long, map, pageNum } = query.data;
  const params = new URLSearchParams({
    lat: String(lat),
    long: String(long),
    map,
    source: "PublicRecord",
    fields: PARCEL_FIELDS,
    resultsPerPage: String(PARCEL_PAGE_SIZE),
    pageNum: String(pageNum),
  });

  try {
    const response = await fetch(`${REPLIERS_BASE_URL}/locations?${params.toString()}`, {
      headers: {
        Accept: "application/json",
        "REPLIERS-API-KEY": apiKey,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      // Repliers reports an out-of-range page as 400 instead of an empty result.
      // The client uses an empty page as the normal signal that a viewport's
      // parcel pagination is complete.
      if (response.status === 400 && pageNum > 1) {
        res.json(GetParcelDataResponse.parse({
          parcels: [],
          pageNum,
          fetchedAt: new Date().toISOString(),
        }));
        return;
      }
      throw new Error(`Repliers returned ${response.status}`);
    }

    res.json(GetParcelDataResponse.parse({
      parcels: unwrapLocations(await response.json()),
      pageNum,
      fetchedAt: new Date().toISOString(),
    }));
  } catch (error) {
    req.log.error({ err: error, pageNum }, "Failed to fetch parcel page from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;