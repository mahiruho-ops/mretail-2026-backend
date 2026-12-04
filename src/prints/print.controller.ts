import { Controller, Get, Param, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { PrintService } from "./print.service";

@Controller("companies/:companyId")
export class PrintController {
  constructor(private readonly prints: PrintService) {}

  @Get("sale-invoices/:id/print")
  saleInvoice(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.prints.saleInvoice(request.user.id, companyId, id);
  }

  @Get("credit-notes/:id/print")
  creditNote(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.prints.creditNote(request.user.id, companyId, id);
  }

  @Get("purchase-bills/:id/print")
  purchaseBill(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.prints.purchaseBill(request.user.id, companyId, id);
  }

  @Get("debit-notes/:id/print")
  debitNote(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.prints.debitNote(request.user.id, companyId, id);
  }

  @Get("receipts/:id/print")
  receipt(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.prints.receipt(request.user.id, companyId, id);
  }

  @Get("payments/:id/print")
  payment(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.prints.payment(request.user.id, companyId, id);
  }
}
