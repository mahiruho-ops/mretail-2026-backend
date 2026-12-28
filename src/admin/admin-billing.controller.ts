import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query, Req, Res, UseGuards } from "@nestjs/common";
import { BillingService } from "../billing/billing.service";
import { sendPdf, type FileResponse } from "../billing/billing.controller";
import { BypassSubscription } from "../billing/subscription.guard";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { AdminBillingService } from "./admin-billing.service";
import { PlatformAdminGuard } from "./platform-admin.guard";

@Controller("admin/billing")
@UseGuards(PlatformAdminGuard)
@BypassSubscription()
export class AdminBillingController {
  constructor(
    private readonly admin: AdminBillingService,
    private readonly billing: BillingService,
  ) {}

  @Get("settings")
  settings() {
    return this.admin.settings();
  }

  @Patch("settings")
  updateSettings(@Req() request: { user: AuthUser }, @Body() body: unknown) {
    return this.admin.updateSettings(request.user.id, body);
  }

  @Get("offers")
  offers() {
    return this.admin.offers();
  }

  @Post("offers")
  createOffer(@Req() request: { user: AuthUser }, @Body() body: unknown) {
    return this.admin.createOffer(request.user.id, body);
  }

  @Patch("offers/:offerId")
  updateOffer(@Param("offerId") offerId: string, @Body() body: unknown) {
    return this.admin.updateOffer(offerId, body);
  }

  @Get("companies")
  companies(@Query() query: Record<string, unknown>) {
    return this.admin.companies(query);
  }

  @Post("companies/:companyId/activate")
  @HttpCode(200)
  activate(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.admin.activate(request.user.id, companyId, body);
  }

  @Post("companies/:companyId/cancel")
  @HttpCode(200)
  cancel(@Param("companyId") companyId: string, @Body() body: unknown) {
    return this.admin.cancel(companyId, body);
  }

  @Get("orders")
  orders(@Query() query: Record<string, unknown>) {
    return this.admin.orders(query);
  }

  @Get("orders/:orderId/invoice.pdf")
  async invoice(@Param("orderId") orderId: string, @Res() response: FileResponse): Promise<void> {
    sendPdf(response, await this.billing.invoiceOf(orderId, null));
  }
}
