import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { DocumentPost } from "../rate-limit/document-post.decorator";
import { PaymentService } from "./payment.service";

@Controller("companies/:companyId/payments")
export class PaymentController {
  constructor(private readonly payments: PaymentService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.payments.list(request.user.id, companyId, query);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.payments.create(request.user.id, companyId, body);
  }

  @Get(":id")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.payments.get(request.user.id, companyId, id);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.payments.update(request.user.id, companyId, id, body);
  }

  @Delete(":id")
  remove(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.payments.remove(request.user.id, companyId, id);
  }

  @Post(":id/post")
  @DocumentPost()
  post(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.payments.post(request.user.id, companyId, id);
  }
}
