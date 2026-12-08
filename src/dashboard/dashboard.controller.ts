import { Controller, Get, Param, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { DashboardService } from "./dashboard.service";

@Controller("companies/:companyId/dashboard")
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get()
  summary(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.dashboard.summary(request.user.id, companyId, query);
  }
}
