import { Router, type IRouter } from "express";
import {
  GetParcelDetailsQueryParams,
  GetParcelDetailsResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();
const REPLIERS_BASE_URL = "https://api.repliers.io";
const PARCEL_DETAILS_FIELDS = [
  "locationId",
  "publicRecord.apn",
  "publicRecord.ownerFullName",
  "publicRecord.assessedValue",
  "publicRecord.taxAmount",
  "publicRecord.yearBuiltActual",
  "publicRecord.totalBuildingSqft",
  "publicRecord.zoningCode",
].join(",");

function unwrapLocation(payload: unknown): Record<string, unknown> | null {
  if (Array.isArray(payload)) return (payload[0] as Record<string, unknown> | undefined) ?? null;
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  for (const key of ["locations", "results", "data"]) {
    if (Array.isArray(record[key])) return (record[key][0] as Record<string, unknown> | undefined) ?? null;
  }
  return record;
}

router.get("/parcel-details", async (req, res): Promise<void> => {
  const query = GetParcelDetailsQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: query.error.message });
    return;
  }

  const apiKey = process.env.REPLIERS_API_KEY;
  if (!apiKey) {
    req.log.error("REPLIERS_API_KEY is not configured");
    res.status(502).json({ error: "Property data service is not configured" });
    return;
  }

  const params = new URLSearchParams({
    lat: String(query.data.lat),
    long: String(query.data.long),
    source: "PublicRecord",
    locationId: query.data.locationId,
    fields: PARCEL_DETAILS_FIELDS,
  });

  try {
    const response = await fetch(`${REPLIERS_BASE_URL}/locations?${params.toString()}`, {
      headers: {
        Accept: "application/json",
        "REPLIERS-API-KEY": apiKey,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Repliers returned ${response.status}`);

    const parcel = unwrapLocation(await response.json());
    if (!parcel) {
      res.status(404).json({ error: "Parcel not found" });
      return;
    }
    res.json(GetParcelDetailsResponse.parse(parcel));
  } catch (error) {
    req.log.error({ err: error, locationId: query.data.locationId }, "Failed to fetch parcel details from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;