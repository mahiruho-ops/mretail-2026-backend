import { Controller, Get, Req } from "@nestjs/common";
import { APP_VERSION } from "../common/app-version";
import type { AuthUser } from "../rate-limit/document-post.decorator";

@Controller()
export class MeController {
  @Get("me")
  me(@Req() request: { user: AuthUser }): AuthUser & { appVersion: string } {
    return { ...request.user, appVersion: APP_VERSION };
  }
}
