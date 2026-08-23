import { Router, type IRouter } from "express";
import autocompleteRouter from "./autocomplete";
import healthRouter from "./health";
import listingDetailsRouter from "./listing-details";
import listingFilterOptionsRouter from "./listing-filter-options";
import mapDataRouter from "./map-data";
import parcelDataRouter from "./parcel-data";
import parcelDetailsRouter from "./parcel-details";
import soldListingsRouter from "./sold-listings";

const router: IRouter = Router();

router.use(autocompleteRouter);
router.use(healthRouter);
router.use(listingDetailsRouter);
router.use(listingFilterOptionsRouter);
router.use(mapDataRouter);
router.use(parcelDataRouter);
router.use(parcelDetailsRouter);
router.use(soldListingsRouter);

export default router;
