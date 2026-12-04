import { Body, Controller, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { UnitsService } from "./units.service";

@Controller("companies/:companyId/units")
export class UnitsController {
  constructor(private readonly units: UnitsService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.units.list(request.user.id, companyId, query);
  }

  @Post()
  create(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Body() body: unknown,
  ) {
    return this.units.create(request.user.id, companyId, body);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.units.update(request.user.id, companyId, id, body);
  }
}
