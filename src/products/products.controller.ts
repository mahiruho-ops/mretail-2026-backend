import { Body, Controller, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { ProductsService } from "./products.service";

@Controller("companies/:companyId/products")
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  list(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Query() query: unknown,
  ) {
    return this.products.list(request.user.id, companyId, query);
  }

  @Post()
  create(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Body() body: unknown,
  ) {
    return this.products.create(request.user.id, companyId, body);
  }

  @Get(":id")
  get(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Query() query: unknown,
  ) {
    return this.products.get(request.user.id, companyId, id, query);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.products.update(request.user.id, companyId, id, body);
  }
}
