import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from "@nestjs/common";
import { Public } from "../auth/public.decorator";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { BillingService } from "./billing.service";
import { BypassSubscription } from "./subscription.guard";

export type FileResponse = {
  set(headers: Record<string, string>): void;
  send(body: Buffer): void;
};

export function sendPdf(response: FileResponse, file: { fileName: string; data: Buffer }): void {
  response.set({
    "Content-Type": "application/pdf",
    "Content-Disposition": `attachment; filename="${file.fileName}"`,
    "Content-Length": String(file.data.length),
    "Cache-Control": "private, no-store",
  });
  response.send(file.data);
}

@Controller("companies/:companyId/billing")
@BypassSubscription()
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Get("status")
  status(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string) {
    return this.billing.status(request.user.id, companyId);
  }

  @Post("quote")
  @HttpCode(200)
  quote(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.billing.quote(request.user.id, companyId, body);
  }

  @Post("checkout")
  @HttpCode(200)
  checkout(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.billing.checkout(request.user, companyId, body);
  }

  @Post("verify")
  @HttpCode(200)
  verify(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.billing.verify(request.user.id, companyId, body);
  }

  @Get("orders/:orderId/invoice.pdf")
  async invoice(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("orderId") orderId: string,
    @Res() response: FileResponse,
  ): Promise<void> {
    sendPdf(response, await this.billing.invoice(request.user.id, companyId, orderId));
  }
}

@Controller("webhooks")
export class WebhookController {
  constructor(private readonly billing: BillingService) {}

  @Public()
  @Post("razorpay")
  @HttpCode(200)
  razorpay(
    @Req() request: { rawBody?: Buffer },
    @Headers("x-razorpay-signature") signature: string | undefined,
    @Headers("x-razorpay-event-id") eventId: string | undefined,
  ) {
    return this.billing.webhook(request.rawBody, signature, eventId);
  }
}
