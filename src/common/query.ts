import { BadRequestException } from "@nestjs/common";
import { dateParam } from "./dates";

export function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

export function addDateRange(where: string[], values: unknown[], input: Record<string, unknown>, column: string): void {
  const from = dateParam(input.fromDate, "fromDate");
  const to = dateParam(input.toDate, "toDate");
  if (from && to && from > to) throw new BadRequestException("fromDate must be on or before toDate");
  if (from) {
    values.push(from);
    where.push(`${column} >= $${values.length}`);
  }
  if (to) {
    values.push(to);
    where.push(`${column} <= $${values.length}`);
  }
}
