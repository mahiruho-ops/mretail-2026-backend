import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { DocumentPost } from "../rate-limit/document-post.decorator";
import { OpeningStockService } from "./opening-stock.service";

@Controller("companies/:companyId/opening-stocks")
export class OpeningStockController {
  constructor(private readonly openingStock: OpeningStockService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.openingStock.list(request.user.id, companyId, query);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.openingStock.create(request.user.id, companyId, body);
  }

  @Get(":id")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.openingStock.get(request.user.id, companyId, id);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.openingStock.update(request.user.id, companyId, id, body);
  }

  @Delete(":id")
  remove(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.openingStock.remove(request.user.id, companyId, id);
  }

  @Post(":id/post")
  @DocumentPost()
  post(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.openingStock.post(request.user.id, companyId, id);
  }
}
