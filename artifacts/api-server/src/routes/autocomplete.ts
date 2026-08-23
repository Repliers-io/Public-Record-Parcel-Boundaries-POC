import { Router, type IRouter } from "express";

const router: IRouter = Router();
const REPLIERS_BASE_URL = "https://api.repliers.io";
const AUTOCOMPLETE_FIELDS =
  "locationId,name,map.latitude,map.longitude,address.streetAddress,address.city,address.state,address.zip,classification,subType,size,publicRecord.ownerFullName";

function unwrapLocations(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  const e = payload as Record<string, unknown>;
  const candidate = e.locations ?? e.results ?? e.data ?? e.suggestions;
  if (Array.isArray(candidate)) return candidate;
  return [];
}

router.get("/autocomplete", async (req, res): Promise<void> => {
  const { search } = req.query;
  if (!search || typeof search !== "string" || !search.trim()) {
    res.status(400).json({ error: "search query required" });
    return;
  }

  const url = new URL(`${REPLIERS_BASE_URL}/locations/autocomplete`);
  url.searchParams.set("search", search.trim());
  url.searchParams.set("fields", AUTOCOMPLETE_FIELDS);

  const upstream = await fetch(url.toString(), {
    headers: { "REPLIERS-API-KEY": process.env.REPLIERS_API_KEY ?? "" },
  });

  if (!upstream.ok) {
    res.status(upstream.status).json({ error: "upstream error" });
    return;
  }

  const data = await upstream.json() as unknown;
  res.json({ suggestions: unwrapLocations(data) });
});

export default router;
