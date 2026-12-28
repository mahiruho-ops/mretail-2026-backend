import { Logger } from "@nestjs/common";
import type { CorsOptions } from "@nestjs/common/interfaces/external/cors-options.interface";
import { ConfigService } from "@nestjs/config";
import { HttpAdapterHost, NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { AppModule } from "./app.module";
import { DatabaseConflictFilter } from "./common/database-conflict.filter";
import type { AppEnv } from "./config/env";
import { setupSwagger } from "./swagger";

async function bootstrap() {
  // rawBody keeps the exact webhook bytes for the Razorpay signature check; JSON parsing is unchanged.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { rawBody: true });
  const config = app.get(ConfigService<AppEnv, true>);
  const trustProxy = config.get("TRUST_PROXY", { infer: true });
  if (trustProxy > 0) {
    app.set("trust proxy", trustProxy);
  }
  const port = config.get("PORT", { infer: true });
  const basePath = config.get("BASE_PATH", { infer: true });
  const clientOrigin = config.get("CLIENT_ORIGIN", { infer: true });

  const publicPrefix = `/${basePath}/api/public/`;
  app.enableCors((request: { url?: string }, callback: (error: Error | null, options: CorsOptions) => void) => {
    if (request.url?.startsWith(publicPrefix)) {
      // Public catalog data, read without cookies, so any site (the landing page) may fetch it.
      callback(null, { origin: "*", methods: ["GET", "HEAD"], credentials: false });
      return;
    }
    callback(null, {
      origin: (origin: string | undefined, allow: (error: Error | null, value?: boolean | string) => void) => {
        if (!origin || origin === clientOrigin) {
          allow(null, clientOrigin);
          return;
        }
        allow(null, false);
      },
      credentials: true,
      exposedHeaders: ["Content-Disposition"],
    });
  });
  app.setGlobalPrefix(`${basePath}/api`);
  app.useGlobalFilters(new DatabaseConflictFilter(app.get(HttpAdapterHost).httpAdapter));
  if (config.get("API_DOCS", { infer: true })) {
    setupSwagger(app, basePath, config.get("AUTH_ACCESS_COOKIE", { infer: true }));
  }
  app.enableShutdownHooks();
  await app.listen(port);

  Logger.log(
    `listening on http://localhost:${port}/${basePath}/api/health`,
    "Bootstrap",
  );
}

void bootstrap();
