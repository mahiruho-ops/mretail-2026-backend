import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import Redis from "ioredis";
import type { AppEnv } from "../config/env";

const HIT_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return current
`;

@Injectable()
export class RedisClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisClient.name);
  readonly client: Redis;

  constructor(config: ConfigService<AppEnv, true>) {
    this.client = new Redis(config.get("REDIS_URL", { infer: true }), {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
    });
    this.client.on("error", (error: Error) => {
      this.logger.error(error.message);
    });
  }

  async onModuleInit(): Promise<void> {
    await this.client.connect();
    const pong = await this.client.ping();
    if (pong !== "PONG") {
      throw new Error("Redis ping failed");
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.client.quit();
  }

  async peek(key: string, limit: number, windowSeconds = 60): Promise<{ allowed: boolean; retryAfter: number }> {
    const count = Number((await this.client.get(key)) ?? 0);
    if (count < limit) {
      return { allowed: true, retryAfter: 0 };
    }
    const ttl = await this.client.ttl(key);
    return { allowed: false, retryAfter: ttl > 0 ? ttl : windowSeconds };
  }

  async hit(key: string, limit: number, windowSeconds = 60): Promise<{ allowed: boolean; retryAfter: number }> {
    const count = Number(await this.client.eval(HIT_SCRIPT, 1, key, String(windowSeconds)));
    if (count <= limit) {
      return { allowed: true, retryAfter: 0 };
    }
    const ttl = await this.client.ttl(key);
    return { allowed: false, retryAfter: ttl > 0 ? ttl : windowSeconds };
  }
}
