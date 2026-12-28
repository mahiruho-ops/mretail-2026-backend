import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { APP_GUARD } from "@nestjs/core";
import { AuthClient } from "./auth/auth.client";
import { AuthGuard } from "./auth/auth.guard";
import { MeController } from "./auth/me.controller";
import { UsersService } from "./auth/users.service";
import { validateEnv } from "./config/env";
import { Database } from "./db/database";
import { CreditNoteController } from "./credit-notes/credit-note.controller";
import { CreditNoteService } from "./credit-notes/credit-note.service";
import { DebitNoteController } from "./debit-notes/debit-note.controller";
import { DebitNoteService } from "./debit-notes/debit-note.service";
import { BalanceController } from "./balances/balance.controller";
import { BalanceService } from "./balances/balance.service";
import { CompanyController } from "./company/company.controller";
import { CompanyService } from "./company/company.service";
import { MembershipService } from "./company/membership.service";
import { OpeningStockController } from "./opening-stock/opening-stock.controller";
import { OpeningStockService } from "./opening-stock/opening-stock.service";
import { CustomersController } from "./parties/customers.controller";
import { CustomersService, SuppliersService } from "./parties/parties.service";
import { SuppliersController } from "./parties/suppliers.controller";
import { HealthController } from "./health.controller";
import { PaymentController } from "./payments/payment.controller";
import { PaymentService } from "./payments/payment.service";
import { PurchaseBillController } from "./purchase-bills/purchase-bill.controller";
import { PurchaseBillService } from "./purchase-bills/purchase-bill.service";
import { SaleController } from "./sales/sale.controller";
import { SaleService } from "./sales/sale.service";
import { ReceiptController } from "./receipts/receipt.controller";
import { ReceiptService } from "./receipts/receipt.service";
import { PrintController } from "./prints/print.controller";
import { PrintService } from "./prints/print.service";
import { ProductsController } from "./products/products.controller";
import { ProductsService } from "./products/products.service";
import { RateLimiter } from "./rate-limit/rate-limiter";
import { RateLimitGuard } from "./rate-limit/rate-limit.guard";
import { RedisClient } from "./redis/redis.client";
import { ReportsController } from "./reports/reports.controller";
import { ReportsService } from "./reports/reports.service";
import { DashboardController } from "./dashboard/dashboard.controller";
import { DashboardService } from "./dashboard/dashboard.service";
import { DocumentSeriesController } from "./document-series/document-series.controller";
import { DocumentSeriesService } from "./document-series/document-series.service";
import { StaffController } from "./staff/staff.controller";
import { StaffService } from "./staff/staff.service";
import { StockController } from "./stock/stock.controller";
import { StockService } from "./stock/stock.service";
import { UnitsController } from "./units/units.controller";
import { UnitsService } from "./units/units.service";
import { AdminBillingController } from "./admin/admin-billing.controller";
import { AdminBillingService } from "./admin/admin-billing.service";
import { AdminConsoleController } from "./admin/admin-console.controller";
import { PlatformAdminGuard } from "./admin/platform-admin.guard";
import { BillingController, WebhookController } from "./billing/billing.controller";
import { BillingService } from "./billing/billing.service";
import { PublicPricingController } from "./billing/public-pricing.controller";
import { RazorpayClient } from "./billing/razorpay.client";
import { SubscriptionGuard } from "./billing/subscription.guard";

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      validate: validateEnv,
    }),
  ],
  controllers: [
    HealthController,
    MeController,
    CompanyController,
    UnitsController,
    ProductsController,
    CustomersController,
    SuppliersController,
    StaffController,
    DashboardController,
    DocumentSeriesController,
    OpeningStockController,
    PurchaseBillController,
    PaymentController,
    DebitNoteController,
    SaleController,
    ReceiptController,
    CreditNoteController,
    StockController,
    BalanceController,
    PrintController,
    ReportsController,
    BillingController,
    WebhookController,
    AdminBillingController,
    AdminConsoleController,
    PublicPricingController,
  ],
  providers: [
    Database,
    RedisClient,
    RateLimiter,
    AuthClient,
    UsersService,
    CompanyService,
    MembershipService,
    UnitsService,
    ProductsService,
    CustomersService,
    SuppliersService,
    StaffService,
    DashboardService,
    DocumentSeriesService,
    OpeningStockService,
    PurchaseBillService,
    PaymentService,
    DebitNoteService,
    SaleService,
    ReceiptService,
    CreditNoteService,
    StockService,
    BalanceService,
    PrintService,
    ReportsService,
    RazorpayClient,
    BillingService,
    AdminBillingService,
    PlatformAdminGuard,
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RateLimitGuard },
    { provide: APP_GUARD, useClass: SubscriptionGuard },
  ],
})
export class AppModule {}
