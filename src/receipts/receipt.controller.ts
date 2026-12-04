import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { DocumentPost } from "../rate-limit/document-post.decorator";
import { ReceiptService } from "./receipt.service";

@Controller("companies/:companyId/receipts")
export class ReceiptController {
  constructor(private readonly receipts: ReceiptService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.receipts.list(request.user.id, companyId, query);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.receipts.create(request.user.id, companyId, body);
  }

  @Get(":id")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.receipts.get(request.user.id, companyId, id);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.receipts.update(request.user.id, companyId, id, body);
  }

  @Delete(":id")
  remove(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.receipts.remove(request.user.id, companyId, id);
  }

  @Post(":id/post")
  @DocumentPost()
  post(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.receipts.post(request.user.id, companyId, id);
  }
}
