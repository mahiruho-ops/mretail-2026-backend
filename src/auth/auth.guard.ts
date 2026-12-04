import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { RateLimiter } from "../rate-limit/rate-limiter";
import { AuthClient } from "./auth.client";
import { IS_PUBLIC } from "./public.decorator";
import { UsersService } from "./users.service";

type IncomingRequest = {
  headers: { cookie?: string | string[] };
  ip?: string;
  socket: { remoteAddress?: string };
  user?: AuthUser;
};

type CookieResponse = {
  append?(name: string, value: string): void;
  setHeader(name: string, value: string | string[]): void;
};

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: AuthClient,
    private readonly users: UsersService,
    private readonly limiter: RateLimiter,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }

    const http = context.switchToHttp();
    const request = http.getRequest<IncomingRequest>();
    const response = http.getResponse<CookieResponse>();
    const ip = request.ip || request.socket.remoteAddress || "unknown";
    const cookie = cookieHeader(request.headers.cookie);
    if (cookie) {
      await this.limiter.assertUnder(response, "anon", ip);
    }
    const user = cookie ? await this.auth.profile(cookie, response) : null;
    if (!user) {
      await this.limiter.consume(response, "anon", ip);
      throw new UnauthorizedException();
    }

    await this.users.touch(user);
    request.user = user;
    return true;
  }
}

function cookieHeader(cookie: string | string[] | undefined): string {
  if (Array.isArray(cookie)) {
    return cookie.join("; ");
  }
  return cookie ?? "";
}
