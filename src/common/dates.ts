import { BadRequestException } from "@nestjs/common";

const IST_OFFSET_MS = 330 * 60 * 1000;

export function shopToday(): string {
  return new Date(Date.now() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

export function addDays(iso: string, days: number): string {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function withinDays(value: unknown, field = "expiringWithinDays"): number {
  if (value === undefined || value === "") return 30;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 365) throw new BadRequestException(`${field} must be an integer from 1 to 365`);
  return parsed;
}

export function dateParam(value: unknown, field: string): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new BadRequestException(`${field} must be a date (YYYY-MM-DD)`);
  }
  return value;
}
