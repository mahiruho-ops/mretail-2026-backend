import { Body, Controller, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { StaffService } from "./staff.service";

@Controller("companies/:companyId/staff")
export class StaffController {
  constructor(private readonly staff: StaffService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.staff.list(request.user.id, companyId, query);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.staff.create(request.user.id, companyId, body);
  }

  @Get(":id")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.staff.get(request.user.id, companyId, id);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.staff.update(request.user.id, companyId, id, body);
  }
}
