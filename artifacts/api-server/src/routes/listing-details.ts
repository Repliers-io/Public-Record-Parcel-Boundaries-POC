import { Router, type IRouter } from "express";
import {
  GetListingDetailsQueryParams,
  GetListingDetailsResponse,
} from "@workspace/api-zod";

const router: IRouter = Router();
const REPLIERS_BASE_URL = "https://api.repliers.io";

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
    const response = await fetch(
      `${REPLIERS_BASE_URL}/listings/${encodeURIComponent(query.data.mlsNumber)}?${new URLSearchParams({ boardId: query.data.boardId, locations: "true", locationsSource: "PublicRecord" }).toString()}`,
      {
        headers: {
          Accept: "application/json",
          "REPLIERS-API-KEY": apiKey,
        },
        signal: AbortSignal.timeout(12_000),
      },
    );

    if (response.status === 404) {
      res.status(404).json({ error: "Listing not found" });
      return;
    }
    if (!response.ok) {
      throw new Error(`Repliers returned ${response.status}`);
    }

    res.json(GetListingDetailsResponse.parse(await response.json()));
  } catch (error) {
    req.log.error({ err: error }, "Failed to fetch listing details from Repliers");
    res.status(502).json({ error: "Property data service is unavailable" });
  }
});

export default router;