import { BadRequestException } from "@nestjs/common";

export function knownFields(input: Record<string, unknown>, allowed: readonly string[], where = ""): Record<string, unknown> {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new BadRequestException(`unknown field ${where ? `${where}.` : ""}${key}`);
  }
  return input;
}
