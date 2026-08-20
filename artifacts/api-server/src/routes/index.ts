import { Router, type IRouter } from "express";
import healthRouter from "./health";
import listingDetailsRouter from "./listing-details";
import mapDataRouter from "./map-data";
import parcelDataRouter from "./parcel-data";
import parcelDetailsRouter from "./parcel-details";

const router: IRouter = Router();

router.use(healthRouter);
router.use(listingDetailsRouter);
router.use(mapDataRouter);
router.use(parcelDataRouter);
router.use(parcelDetailsRouter);

export default router;
