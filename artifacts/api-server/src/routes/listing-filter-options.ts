import { Router, type IRouter } from "express";
import { GetListingFilterOptionsResponse } from "@workspace/api-zod";

const router: IRouter = Router();
const REPLIERS_BASE_URL = "https://api.repliers.io";

type AnyRecord = Record<string, unknown>;

function readString(source: AnyRecord, keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

function normalizeStyles(payload: unknown): string[] {
  if (!payload || typeof payload !== "object") return [];
  const root = payload as AnyRecord;
  const aggregates = root.aggregates as AnyRecord | undefined;
  const details = aggregates?.details as AnyRecord | undefined;
  const styleAggregate = details?.style;
  if (!styleAggregate) return [];

  const values = Array.isArray(styleAggregate)
    ? styleAggregate
    : typeof styleAggregate === "object"
      ? Object.entries(styleAggregate).map(([key, value]) =>
        value && typeof value === "object" ? { value: key, ...(value as AnyRecord) } : { value: key },
      )
      : [styleAggregate];

  return Array.from(new Set(values.flatMap((item) => {
    if (typeof item === "string" || typeof item === "number") return [String(item).trim()];
    if (!item || typeof item !== "object") return [];
    const value = readString(item as AnyRecord, ["value", "name", "label", "key"]);
    return value ? [value] : [];
  }))).sort((a, b) => a.localeCompare(b));
}

router.get("/listing-filter-options", async (req, res): Promise<void> => {
  const apiKey = process.env.REPLIERS_API_KEY;
  if (!apiKey) {
    req.log.error("REPLIERS_API_KEY is not configured");
    res.status(502).json({ error: "Property data service is not configured" });
    return;
  }

  const params = new URLSearchParams({
    aggregates: "details.style",
    fields: "details.style",
    listings: "false",
    type: "sale",
  });

  try {
    const response = await fetch(`${REPLIERS_BASE_URL}/listings?${params.toString()}`, {
      headers: {
        Accept: "application/json",
        "REPLIERS-API-KEY": apiKey,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) throw new Error(`Repliers returned ${response.status}`);

    res.json(GetListingFilterOptionsResponse.parse({
      styles: normalizeStyles(await response.json()),
      fetchedAt: new Date().toISOString(),
    }));
  } catch (error) {
    req.log.error({ err: error }, "Failed to fetch listing filter options from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;