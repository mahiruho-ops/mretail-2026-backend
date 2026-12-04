import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { Database } from "../db/database";

@Injectable()
export class MembershipService {
  constructor(private readonly database: Database) {}

  async requireMember(userId: string, companyId: string): Promise<string> {
    const role = await this.role(userId, companyId);
    if (!role) {
      throw new NotFoundException("Company not found");
    }
    return role;
  }

  async requireOwner(userId: string, companyId: string): Promise<void> {
    const role = await this.requireMember(userId, companyId);
    if (role !== "owner") {
      throw new ForbiddenException("Owner role required");
    }
  }

  private async role(userId: string, companyId: string): Promise<string | null> {
    if (!isUuid(companyId)) {
      throw new BadRequestException("Invalid company id");
    }
    const result = await this.database.pool.query<{ role: string }>(
      "SELECT role FROM company_members WHERE company_id = $1 AND user_id = $2",
      [companyId, userId],
    );
    return result.rows[0]?.role ?? null;
  }
}

export function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
