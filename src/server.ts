import dotenv from "dotenv";

// Server entry point - auto reloaded
dotenv.config();

import type { NextFunction, Request, Response } from "express";
import { createApp } from "./app";
import { connect } from "./config/database";
import path from "path";
import SwaggerParser from "@apidevtools/swagger-parser";
import swaggerUi from "swagger-ui-express";
import { reminderCronService } from "./modules/notification/reminder.cron";
import { cacheCleanupService } from "./services/cache-cleanup.service";
import { initCronJobs } from "./services/cron.service";
import { startNotificationWorker } from "./modules/notification/notification.worker";

const mountSwaggerDocs = (app: ReturnType<typeof createApp>) => {
  let cachedMiddleware: ReturnType<typeof swaggerUi.setup> | null = null;
  let loadingPromise: Promise<ReturnType<typeof swaggerUi.setup>> | null = null;

  const ensureSwagger = async () => {
    if (cachedMiddleware) return cachedMiddleware;
    if (!loadingPromise) {
      const openApiPath = path.resolve(process.cwd(), "openapi", "openapi.yml");
      loadingPromise = SwaggerParser.dereference(openApiPath)
        .then((openApi) => {
          cachedMiddleware = swaggerUi.setup(openApi as object, {
            swaggerOptions: { persistAuthorization: true },
          });
          return cachedMiddleware;
        })
        .catch((err) => {
          loadingPromise = null;
          throw err;
        });
    }
    return loadingPromise;
  };

  app.use(
    "/docs",
    swaggerUi.serve,
    (req: Request, res: Response, next: NextFunction) => {
      ensureSwagger()
        .then((mw) => mw(req, res, next))
        .catch((err) => next(err));
    },
  );
};

const bootstrap = async (): Promise<void> => {
  await connect();

  const app = createApp();

  // Mount Swagger lazily so Render cold starts don't block parsing OpenAPI YAML
  mountSwaggerDocs(app);

  const port: number | string = process.env.PORT || 3002;

  app.listen(port, () => {
    console.log(`App listening on port ${port}`);

    // Start reminder cron job
    reminderCronService.start();
    console.log(`Reminder cron job started for deadline alerts`);
    void startNotificationWorker();

    // Start cache cleanup job
    cacheCleanupService.start();
    console.log(`Cache cleanup job started (runs every 1 hour)`);

    // Start daily task cleanup & archive cron job
    initCronJobs();
  });
};

void bootstrap();
