import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnsupportedMediaTypeException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppEnv } from "../config/env";
import type { AuthUser } from "../rate-limit/document-post.decorator";

const readMethods = new Set(["GET", "HEAD", "OPTIONS"]);

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  private readonly adminIds: Set<string>;

  constructor(config: ConfigService<AppEnv, true>) {
    this.adminIds = new Set(config.get("PLATFORM_ADMIN_USER_IDS", { infer: true }));
  }

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<{ method: string; headers: Record<string, string | string[] | undefined>; user?: AuthUser }>();
    const user = request.user;
    if (!user || !this.adminIds.has(user.id.toLowerCase())) throw new ForbiddenException("Platform admin access required");
    if (!readMethods.has(request.method)) {
      const contentType = request.headers["content-type"];
      const value = Array.isArray(contentType) ? contentType[0] : contentType;
      if (!value || !value.toLowerCase().startsWith("application/json")) {
        throw new UnsupportedMediaTypeException("Send the body as application/json");
      }
    }
    return true;
  }
}
