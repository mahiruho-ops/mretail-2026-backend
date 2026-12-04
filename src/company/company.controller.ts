import { Body, Controller, Get, Param, Patch, Post, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { CompanyService } from "./company.service";

@Controller("companies")
export class CompanyController {
  constructor(private readonly company: CompanyService) {}

  @Get()
  list(@Req() request: { user: AuthUser }) {
    return this.company.list(request.user.id);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Body() body: unknown) {
    return this.company.create(request.user.id, body);
  }

  @Get(":companyId")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string) {
    return this.company.get(request.user.id, companyId);
  }

  @Patch(":companyId")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Body() body: unknown,
  ) {
    return this.company.update(request.user.id, companyId, body);
  }
}
