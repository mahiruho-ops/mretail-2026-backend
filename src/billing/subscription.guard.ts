import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, SetMetadata } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { Reflector } from "@nestjs/core";
import { IS_PUBLIC } from "../auth/public.decorator";
import { MembershipService } from "../company/membership.service";
import type { AppEnv } from "../config/env";
import { Database } from "../db/database";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { billingFor } from "./billing-store";

export const BYPASS_SUBSCRIPTION = "bypass_subscription";

// Routes an owner needs while the business is read-only: billing itself, and fixing company details before paying.
export const BypassSubscription = () => SetMetadata(BYPASS_SUBSCRIPTION, true);

const readMethods = new Set(["GET", "HEAD", "OPTIONS"]);

type GuardedRequest = { method: string; params?: Record<string, string>; user?: AuthUser };

@Injectable()
export class SubscriptionGuard implements CanActivate {
  private readonly enforced: boolean;

  constructor(
    config: ConfigService<AppEnv, true>,
    private readonly reflector: Reflector,
    private readonly database: Database,
    private readonly membership: MembershipService,
  ) {
    this.enforced = config.get("BILLING_ENFORCED", { infer: true });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (!this.enforced) return true;
    const request = context.switchToHttp().getRequest<GuardedRequest>();
    const companyId = request.params?.companyId;
    if (!companyId || !request.user || readMethods.has(request.method)) return true;
    const skip = this.reflector.getAllAndOverride<boolean>(BYPASS_SUBSCRIPTION, [context.getHandler(), context.getClass()])
      || this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [context.getHandler(), context.getClass()]);
    if (skip) return true;

    // A non-member gets the usual 404 here, never the billing state of someone else's business.
    await this.membership.requireMember(request.user.id, companyId);
    const billing = await billingFor(this.database.pool, companyId);
    if (!billing.readOnly) return true;
    throw new HttpException(
      {
        statusCode: HttpStatus.PAYMENT_REQUIRED,
        code: "SUBSCRIPTION_REQUIRED",
        billingStatus: billing.status,
        endsAt: billing.endsAt,
        message:
          billing.status === "none"
            ? "This business has no subscription, so it is read-only. Subscribe to create or edit records."
            : "The subscription for this business has ended, so it is read-only. Renew to create or edit records.",
      },
      HttpStatus.PAYMENT_REQUIRED,
    );
  }
}
