import { Router, type IRouter } from "express";
import { GetSoldListingsQueryParams, GetSoldListingsResponse } from "@workspace/api-zod";

const router: IRouter = Router();
const REPLIERS_BASE_URL = "https://api.repliers.io";
const SOLD_PAGE_SIZE = 200;
const SOLD_LISTING_FIELDS = [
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

type RepliersEnvelope = { listings?: unknown[]; results?: unknown[]; data?: unknown[] };
function unwrapListings(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const e = payload as RepliersEnvelope;
  return e.listings ?? e.results ?? e.data ?? [];
}

router.get("/sold-listings", async (req, res): Promise<void> => {
  const parsed = GetSoldListingsQueryParams.safeParse(req.query);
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

  const { west, south, east, north, pageNum } = parsed.data;
  const listingParams = new URLSearchParams({
    fields: SOLD_LISTING_FIELDS,
    map: JSON.stringify([[[west, north], [east, north], [east, south], [west, south]]]),
    status: "U",
    lastStatus: "Sld",
    resultsPerPage: String(SOLD_PAGE_SIZE),
    pageNum: String(pageNum),
  });

  try {
    const response = await fetch(`${REPLIERS_BASE_URL}/listings?${listingParams.toString()}`, {
      headers: { Accept: "application/json", "REPLIERS-API-KEY": apiKey },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Repliers returned ${response.status}`);

    res.json(GetSoldListingsResponse.parse({
      listings: unwrapListings(await response.json()),
      pageNum,
      fetchedAt: new Date().toISOString(),
    }));
  } catch (error) {
    req.log.error({ err: error }, "Failed to fetch sold listings from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;
