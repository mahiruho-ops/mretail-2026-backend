import { Controller, Get, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";

@Controller()
export class MeController {
  @Get("me")
  me(@Req() request: { user: AuthUser }): AuthUser {
    return request.user;
  }
}
