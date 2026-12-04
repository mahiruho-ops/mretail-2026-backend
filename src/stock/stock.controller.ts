import { Controller, Get, Param, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { StockService } from "./stock.service";

@Controller("companies/:companyId/stock")
export class StockController {
  constructor(private readonly stock: StockService) {}

  @Get()
  products(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.stock.products(request.user.id, companyId, query);
  }

  @Get("lots")
  lots(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.stock.lots(request.user.id, companyId, query);
  }
}
