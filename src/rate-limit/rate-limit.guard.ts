import { CanActivate, ExecutionContext, Injectable } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { DOCUMENT_POST, type AuthUser } from "./document-post.decorator";
import { RateLimiter } from "./rate-limiter";

type LimitedRequest = {
  ip?: string;
  socket: { remoteAddress?: string };
  user?: AuthUser;
};

type LimitedResponse = {
  setHeader(name: string, value: string): void;
};

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly limiter: RateLimiter,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<LimitedRequest>();
    const response = http.getResponse<LimitedResponse>();
    const userId = request.user?.id;
    const ip = request.ip || request.socket.remoteAddress || "unknown";
    const documentPost = this.reflector.getAllAndOverride<boolean>(DOCUMENT_POST, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (documentPost && userId) {
      await this.limiter.consume(response, "post", userId);
      return true;
    }
    if (userId) {
      await this.limiter.consume(response, "user", userId);
      return true;
    }
    await this.limiter.consume(response, "anon", ip);
    return true;
  }
}
