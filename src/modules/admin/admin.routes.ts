import { Router } from "express";
import { authMiddleware } from "../../middleware/auth.middleware";
import { adminMiddleware } from "../../middleware/admin.middleware";
import { adminController } from "./admin.controller";

import multer from "multer";
import os from "os";

const adminRouter = Router();

// Disk storage so 500MB+ videos stream directly to temp disk without eating Node.js RAM
const videoUpload = multer({
  dest: os.tmpdir(),
  limits: {
    fileSize: 2 * 1024 * 1024 * 1024, // 2GB max file size
  },
});

const ALLOWED_LOGO_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/webp",
  "image/svg+xml",
  "image/x-icon",
  "image/vnd.microsoft.icon",
]);

const logoUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 5 * 1024 * 1024, // 5MB max for brand logo
  },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_LOGO_MIMES.has(file.mimetype)) {
      cb(null, true);
    } else {
      cb(
        new Error(
          "Định dạng ảnh không hỗ trợ. Vui lòng chọn PNG, JPG, WebP, SVG hoặc ICO.",
        ),
      );
    }
  },
});

const handleLogoUpload = (req: any, res: any, next: any) => {
  logoUpload.single("logo")(req, res, (err: any) => {
    if (!err) return next();
    if (err instanceof multer.MulterError && err.code === "LIMIT_FILE_SIZE") {
      res.status(400).json({ message: "Ảnh logo vượt quá dung lượng tối đa 5MB" });
      return;
    }
    res.status(400).json({ message: err?.message || "File ảnh logo không hợp lệ" });
  });
};

// Public GET guide video URL & site logo for all users
adminRouter.get("/guide-video", adminController.getGuideVideo);
adminRouter.get("/site-logo", adminController.getSiteLogo);

// All subsequent admin routes require authentication + admin role
adminRouter.use(authMiddleware, adminMiddleware);

// Only admin can upload/reset system brand logo on Cloudinary
adminRouter.post("/site-logo", handleLogoUpload, adminController.uploadSiteLogo);
adminRouter.delete("/site-logo", adminController.resetSiteLogo);

// Only admin can upload/update guide video to Cloudinary or embed from YouTube
adminRouter.post("/guide-video", videoUpload.single("video"), adminController.uploadGuideVideo);
adminRouter.post("/guide-video/embed", adminController.updateGuideVideoEmbed);

// Dashboard
adminRouter.get("/dashboard", adminController.getDashboardStats);

// User management
adminRouter.get("/users", adminController.listUsers);
adminRouter.get("/users/:id", adminController.getUserDetails);
adminRouter.patch("/users/:id/role", adminController.updateUserRole);
adminRouter.patch("/users/:id/ban", adminController.toggleUserBan);

// Task management
adminRouter.get("/tasks", adminController.listAllTasks);
adminRouter.delete("/tasks/:id", adminController.deleteAnyTask);
adminRouter.get("/tasks/stats", adminController.getTaskStats);

// Notification management
adminRouter.post(
  "/notifications/broadcast",
  adminController.broadcastNotification,
);

// Queue management
adminRouter.get("/queue-status", adminController.getQueueStatus);
adminRouter.post("/queue/retry", adminController.retryFailedJobs);

// Cache management
adminRouter.get("/cache/stats", adminController.getCacheStats);
adminRouter.post("/cache/cleanup", adminController.cleanupOldCache);

export default adminRouter;
