import { Controller, Get, Header } from "@nestjs/common";
import { Public } from "../auth/public.decorator";
import { Database } from "../db/database";
import { readSettings } from "./billing-store";
import { BypassSubscription } from "./subscription.guard";

export type PublicPlan = {
  code: string;
  name: string;
  description: string;
  isDefault: boolean;
  amountPaise: number;
  taxPercent: number;
  intervalUnit: "day" | "month" | "year";
  intervalCount: number;
};

@Controller("public")
@Public()
@BypassSubscription()
export class PublicPricingController {
  constructor(private readonly database: Database) {}

  @Get("pricing")
  @Header("Cache-Control", "public, max-age=300")
  async pricing() {
    const pool = this.database.pool;
    const [settings, plans] = await Promise.all([
      readSettings(pool),
      pool.query<{
        code: string;
        name: string;
        description: string;
        is_default: boolean;
        amount_paise: number;
        tax_percent: string;
        interval_unit: PublicPlan["intervalUnit"];
        interval_count: number;
      }>(
        `SELECT p.code, p.name, p.description, p.is_default,
           pr.amount_paise, pr.tax_percent, pr.interval_unit, pr.interval_count
         FROM billing_plans p
         JOIN LATERAL (
           SELECT * FROM billing_plan_prices
           WHERE plan_id = p.id AND is_active AND effective_from <= now()
           ORDER BY effective_from DESC
           LIMIT 1
         ) pr ON true
         WHERE p.is_active
         ORDER BY p.sort_order, p.created_at`,
      ),
    ]);
    return {
      currency: "INR",
      trialEnabled: settings.trialEnabled,
      trialDays: settings.trialDays,
      plans: plans.rows.map(
        (row): PublicPlan => ({
          code: row.code,
          name: row.name,
          description: row.description,
          isDefault: row.is_default,
          amountPaise: row.amount_paise,
          taxPercent: Number(row.tax_percent),
          intervalUnit: row.interval_unit,
          intervalCount: row.interval_count,
        }),
      ),
    };
  }
}
