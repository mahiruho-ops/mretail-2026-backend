import { Body, Controller, Get, Param, Patch, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { DocumentSeriesService } from "./document-series.service";

@Controller("companies/:companyId/document-series")
export class DocumentSeriesController {
  constructor(private readonly series: DocumentSeriesService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.series.list(request.user.id, companyId, query);
  }

  @Patch(":docType")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("docType") docType: string,
    @Body() body: unknown,
  ) {
    return this.series.update(request.user.id, companyId, docType, body);
  }
}
