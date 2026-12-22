import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { AppEnv } from "../config/env";
import type { AuthUser } from "../rate-limit/document-post.decorator";

@Injectable()
export class PlatformAdminGuard implements CanActivate {
  private readonly adminIds: Set<string>;

  constructor(config: ConfigService<AppEnv, true>) {
    this.adminIds = new Set(config.get("PLATFORM_ADMIN_USER_IDS", { infer: true }));
  }

  canActivate(context: ExecutionContext): boolean {
    const user = context.switchToHttp().getRequest<{ user?: AuthUser }>().user;
    if (!user || !this.adminIds.has(user.id.toLowerCase())) throw new ForbiddenException("Platform admin access required");
    return true;
  }
}
