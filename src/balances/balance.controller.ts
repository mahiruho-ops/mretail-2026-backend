import { Controller, Get, Param, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { BalanceService } from "./balance.service";

@Controller("companies/:companyId")
export class BalanceController {
  constructor(private readonly balances: BalanceService) {}

  @Get("customer-balances")
  customers(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.balances.customers(request.user.id, companyId, query);
  }

  @Get("customer-balances/:customerId")
  customer(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("customerId") customerId: string,
    @Query() query: unknown,
  ) {
    return this.balances.customer(request.user.id, companyId, customerId, query);
  }

  @Get("supplier-balances")
  suppliers(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.balances.suppliers(request.user.id, companyId, query);
  }

  @Get("supplier-balances/:supplierId")
  supplier(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("supplierId") supplierId: string,
  ) {
    return this.balances.supplier(request.user.id, companyId, supplierId);
  }
}
