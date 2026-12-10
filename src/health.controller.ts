import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { Public } from "./auth/public.decorator";
import { APP_VERSION } from "./common/app-version";
import { Database } from "./db/database";
import { RedisClient } from "./redis/redis.client";

@Controller("health")
export class HealthController {
  constructor(
    private readonly database: Database,
    private readonly redis: RedisClient,
  ) {}

  @Public()
  @Get()
  async check() {
    await this.database.pool.query("SELECT 1");
    const pong = await this.redis.client.ping();
    if (pong !== "PONG") {
      throw new ServiceUnavailableException();
    }
    return { status: "ok", database: "ok", redis: "ok", version: APP_VERSION };
  }
}
