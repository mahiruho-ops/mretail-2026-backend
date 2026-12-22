import { Logger } from "@nestjs/common";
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

  app.enableCors({
    origin: (origin: string | undefined, callback: (error: Error | null, allow?: boolean | string) => void) => {
      if (!origin || origin === clientOrigin) {
        callback(null, clientOrigin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    exposedHeaders: ["Content-Disposition"],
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
