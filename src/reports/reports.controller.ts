import { Controller, Get, Param, Query, Req, StreamableFile } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import type { ReportName } from "./report-layout";
import { ReportsService } from "./reports.service";

@Controller("companies/:companyId/reports")
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get("sales")
  sales(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.reports.report(request.user.id, companyId, "sales", query);
  }

  @Get("sales/export")
  salesExport(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.file(request.user.id, companyId, "sales", query);
  }

  @Get("purchases")
  purchases(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.reports.report(request.user.id, companyId, "purchases", query);
  }

  @Get("purchases/export")
  purchasesExport(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.file(request.user.id, companyId, "purchases", query);
  }

  @Get("stock")
  stock(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.reports.report(request.user.id, companyId, "stock", query);
  }

  @Get("stock/export")
  stockExport(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.file(request.user.id, companyId, "stock", query);
  }

  @Get("expiry")
  expiry(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.reports.report(request.user.id, companyId, "expiry", query);
  }

  @Get("expiry/export")
  expiryExport(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.file(request.user.id, companyId, "expiry", query);
  }

  private async file(userId: string, companyId: string, report: ReportName, query: unknown): Promise<StreamableFile> {
    const file = await this.reports.export(userId, companyId, report, query);
    return new StreamableFile(file.buffer, {
      type: file.contentType,
      disposition: `attachment; filename="${file.fileName}"`,
      length: file.buffer.length,
    });
  }
}
