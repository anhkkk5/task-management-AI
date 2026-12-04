import express, { Express } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import compression from "compression";
import passport from "passport";
import authRouter from "./modules/auth/auth.routes";
import userRouter from "./modules/user/user.routes";
import taskRouter from "./modules/task/task.routes";
import aiRouter from "./modules/ai/ai.routes";
import notificationRouter from "./modules/notification/notification.routes";
import adminRouter from "./modules/admin/admin.routes";
import scheduleTemplateRouter from "./modules/schedule-template/schedule-template.routes";
import aiScheduleRouter from "./modules/ai-schedule/ai-schedule.routes";
import schedulerRouter from "./modules/scheduler/scheduler.routes";
import freeTimeRouter from "./modules/free-time/free-time.routes";
import guestRouter from "./modules/guest/routes/guest.routes";
import colorsRouter from "./modules/colors/colors.routes";
import teamRouter from "./modules/team/team.routes";
import catalogRouter from "./modules/catalog/catalog.routes";
import routineRouter from "./modules/routine/routine.routes";
import mcpRouter from "./modules/ai/mcp/mcp.routes";
import { setupPassport } from "./config/passport";
import helmet from "helmet";
import { globalLimiter } from "./middleware/rate-limit.middleware";

const getAllowedCorsOrigins = (): string[] => {
  const envOrigins = [process.env.CLIENT_URL, process.env.FRONTEND_URL]
    .filter((value): value is string => Boolean(value))
    .flatMap((value) => value.split(","))
    .map((value) => value.trim())
    .filter(Boolean);

  return Array.from(
    new Set([...envOrigins, "http://localhost:5173", "http://127.0.0.1:5173"]),
  );
};

export const createApp = (): Express => {
  const app: Express = express();

  // Tin cậy reverse proxy (Render / Nginx) để rate-limiter & req.ip nhận đúng IP thật của user
  app.set("trust proxy", 1);

  // 1. Security Headers (Bảo vệ HTTP headers tiêu chuẩn, cấu hình tương thích Swagger & frontend)
  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginResourcePolicy: { policy: "cross-origin" },
    }),
  );

  // Healthcheck ưu tiên cao nhất, không chạm Redis / rate-limit (<1ms cho Render & UptimeRobot)
  app.get("/", (_req, res) => {
    res.send("hello");
  });

  app.get("/healthz", (_req, res) => {
    res.set("Cache-Control", "no-store");
    res.json({ ok: true, ts: Date.now() });
  });

  // 2. Global Rate Limiter (Chống DoS/DDoS diện rộng)
  app.use(globalLimiter);

  app.use(
    cors({
      origin: getAllowedCorsOrigins(),
      credentials: true,
      methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
      allowedHeaders: ["Content-Type", "Authorization", "Mcp-Session-Id"],
      exposedHeaders: ["Mcp-Session-Id"],
    }),
  );

  app.use(
    compression({
      threshold: 1024, // do not bother compressing tiny payloads
      filter: (req, res) => {
        if (req.headers["x-no-compression"]) return false;
        return compression.filter(req, res);
      },
    }),
  );

  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use(express.urlencoded({ extended: true, limit: "1mb" }));

  setupPassport();
  app.use(passport.initialize());

  app.use(((err: any, _req: any, res: any, next: any) => {
    if (err instanceof SyntaxError && "body" in err) {
      res.status(400).json({ message: "JSON không hợp lệ" });
      return;
    }
    next(err);
  }) as any);

  app.use("/auth", authRouter);
  app.use("/users", userRouter);
  app.use("/tasks", taskRouter);
  app.use("/ai", aiRouter);
  app.use("/notifications", notificationRouter);
  app.use("/admin", adminRouter);
  app.use("/schedule-templates", scheduleTemplateRouter);
  app.use("/ai-schedules", aiScheduleRouter);
  app.use("/scheduler", schedulerRouter);
  app.use("/free-time", freeTimeRouter);
  app.use("/guests", guestRouter);
  app.use("/colors", colorsRouter);
  app.use("/teams", teamRouter);
  app.use("/catalog", catalogRouter);
  app.use("/routines", routineRouter);
  app.use("/mcp", mcpRouter);

  return app;
};
