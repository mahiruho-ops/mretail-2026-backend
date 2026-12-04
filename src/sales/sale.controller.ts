import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { DocumentPost } from "../rate-limit/document-post.decorator";
import { SaleService } from "./sale.service";

@Controller("companies/:companyId/sale-invoices")
export class SaleController {
  constructor(private readonly sales: SaleService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.sales.list(request.user.id, companyId, query);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.sales.create(request.user.id, companyId, body);
  }

  @Get(":id")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.sales.get(request.user.id, companyId, id);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.sales.update(request.user.id, companyId, id, body);
  }

  @Delete(":id")
  remove(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.sales.remove(request.user.id, companyId, id);
  }

  @Post(":id/post")
  @DocumentPost()
  post(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.sales.post(request.user.id, companyId, id);
  }
}
