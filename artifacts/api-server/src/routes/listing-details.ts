import { Router, type IRouter } from "express";
import {
  GetListingDetailsQueryParams,
  GetListingDetailsResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();
const REPLIERS_BASE_URL = "https://api.repliers.io";
const LISTING_DETAILS_FIELDS = [
  "boardId",
  "mlsNumber",
  "map.latitude",
  "map.longitude",
  "status",
  "lastStatus",
  "listPrice",
  "listDate",
  "soldPrice",
  "soldDate",
  "closeDate",
  "closingDate",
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
  "details.sqft",
  "details.propertyType",
  "details.yearBuilt",
  "details.description",
  "images",
].join(",");
const LISTING_PUBLIC_RECORD_FIELDS = [
  "locationId",
  "address.area",
  "publicRecord.apn",
  "publicRecord.ownerFullName",
  "publicRecord.assessedValue",
  "publicRecord.taxAmount",
  "publicRecord.yearBuiltActual",
  "publicRecord.lotSizeSqft",
  "publicRecord.lotSizeArea",
  "publicRecord.totalBuildingSqft",
  "publicRecord.zoningCode",
  "publicRecord.legalDescriptionFull",
  "publicRecord.subdivision",
].join(",");

type RepliersEnvelope = { listings?: unknown[]; locations?: unknown[]; results?: unknown[]; data?: unknown[] };

function unwrapItems(payload: unknown): Record<string, unknown>[] {
  if (Array.isArray(payload)) return payload as Record<string, unknown>[];
  if (!payload || typeof payload !== "object") return [];
  const envelope = payload as RepliersEnvelope;
  const items = envelope.listings ?? envelope.locations ?? envelope.results ?? envelope.data ?? [];
  return items.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"));
}

function coordinatesFromListing(listing: Record<string, unknown>): { lat: number; long: number } | null {
  const map = listing.map;
  if (!map || typeof map !== "object") return null;
  const { latitude, longitude } = map as Record<string, unknown>;
  const lat = Number(latitude);
  const long = Number(longitude);
  return Number.isFinite(lat) && Number.isFinite(long) ? { lat, long } : null;
}

async function getPublicRecordLocations(apiKey: string, lat: number, long: number): Promise<Record<string, unknown>[]> {
  const params = new URLSearchParams({
    lat: String(lat),
    long: String(long),
    source: "PublicRecord",
    pointWithinBoundary: "true",
    fields: LISTING_PUBLIC_RECORD_FIELDS,
  });
  const response = await fetch(`${REPLIERS_BASE_URL}/locations?${params.toString()}`, {
    headers: { Accept: "application/json", "REPLIERS-API-KEY": apiKey },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) return [];
  return unwrapItems(await response.json());
}

router.get("/listing-details", async (req, res): Promise<void> => {
  const query = GetListingDetailsQueryParams.safeParse(req.query);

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

  try {
    const knownCoordinates = query.data.lat !== undefined && query.data.long !== undefined
      ? { lat: query.data.lat, long: query.data.long }
      : null;
    const hasLat = query.data.lat !== undefined;
    const hasLong = query.data.long !== undefined;
    if (hasLat !== hasLong) {
      res.status(400).json({ error: "lat and long must be supplied together" });
      return;
    }
    if (
      knownCoordinates &&
      (knownCoordinates.lat < -90 ||
        knownCoordinates.lat > 90 ||
        knownCoordinates.long < -180 ||
        knownCoordinates.long > 180)
    ) {
      res.status(400).json({ error: "lat or long is outside the valid coordinate range" });
      return;
    }
    const listingParams = new URLSearchParams({
      boardId: query.data.boardId,
      mlsNumber: query.data.mlsNumber,
      fields: LISTING_DETAILS_FIELDS,
      resultsPerPage: "1",
    });
    const listingRequest = fetch(`${REPLIERS_BASE_URL}/listings?${listingParams.toString()}`, {
      headers: { Accept: "application/json", "REPLIERS-API-KEY": apiKey },
      signal: AbortSignal.timeout(12_000),
    });
    const locationRequest = knownCoordinates
      ? getPublicRecordLocations(apiKey, knownCoordinates.lat, knownCoordinates.long)
      : null;
    const [response, prefetchedLocations] = await Promise.all([
      listingRequest,
      locationRequest?.catch(() => []) ?? Promise.resolve(null),
    ]);

    if (response.status === 404) {
      res.status(404).json({ error: "Listing not found" });
      return;
    }
    if (!response.ok) {
      throw new Error(`Repliers returned ${response.status}`);
    }

    const listing = unwrapItems(await response.json())[0];
    if (!listing) {
      res.status(404).json({ error: "Listing not found" });
      return;
    }
    const listingCoordinates = coordinatesFromListing(listing);
    const coordinates = listingCoordinates ?? knownCoordinates;
    const coordinatesMatch = knownCoordinates && listingCoordinates
      ? Math.abs(knownCoordinates.lat - listingCoordinates.lat) <= 0.00001 &&
        Math.abs(knownCoordinates.long - listingCoordinates.long) <= 0.00001
      : false;
    const locations = coordinatesMatch && prefetchedLocations
      ? prefetchedLocations
      : coordinates
        ? await getPublicRecordLocations(apiKey, coordinates.lat, coordinates.long)
        : [];

    res.json(GetListingDetailsResponse.parse({ ...listing, locations }));
  } catch (error) {
    req.log.error({ err: error }, "Failed to fetch listing details from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;