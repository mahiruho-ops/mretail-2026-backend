import { HttpException, HttpStatus, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppEnv } from "../config/env";
import { RedisClient } from "../redis/redis.client";

const KEY_PREFIX = "mretail:rl:";

type LimitedResponse = {
  setHeader(name: string, value: string): void;
};

@Injectable()
export class RateLimiter {
  private readonly anonLimit: number;
  private readonly userLimit: number;
  private readonly postLimit: number;

  constructor(
    private readonly redis: RedisClient,
    config: ConfigService<AppEnv, true>,
  ) {
    this.anonLimit = config.get("RATE_LIMIT_ANON_PER_MINUTE", { infer: true });
    this.userLimit = config.get("RATE_LIMIT_USER_PER_MINUTE", { infer: true });
    this.postLimit = config.get("RATE_LIMIT_POST_PER_MINUTE", { infer: true });
  }

  async consume(response: LimitedResponse, kind: "anon" | "user" | "post", id: string): Promise<void> {
    const result = await this.redis.hit(`${KEY_PREFIX}${kind}:${id}`, this.limit(kind));
    reject(response, result);
  }

  async assertUnder(response: LimitedResponse, kind: "anon" | "user" | "post", id: string): Promise<void> {
    const result = await this.redis.peek(`${KEY_PREFIX}${kind}:${id}`, this.limit(kind));
    reject(response, result);
  }

  private limit(kind: "anon" | "user" | "post"): number {
    return kind === "anon" ? this.anonLimit : kind === "user" ? this.userLimit : this.postLimit;
  }
}

function reject(response: LimitedResponse, result: { allowed: boolean; retryAfter: number }): void {
  if (result.allowed) {
    return;
  }
  response.setHeader("Retry-After", String(result.retryAfter));
  throw new HttpException("Too many requests", HttpStatus.TOO_MANY_REQUESTS);
}
