import { Router, Request, Response } from "express";
import { INDUSTRIES, LEVELS, getLevelsForIndustry } from "./catalog.data";

const router = Router();

// Public endpoint: catalog không chứa dữ liệu nhạy cảm
router.get("/industries", (_req: Request, res: Response) => {
  res.set("Cache-Control", "public, max-age=3600, stale-while-revalidate=86400");
  res.json({
    industries: INDUSTRIES.map((industry) => ({
      ...industry,
      levels: getLevelsForIndustry(industry.code),
    })),
    levels: Object.values(LEVELS),
  });
});

export default router;
