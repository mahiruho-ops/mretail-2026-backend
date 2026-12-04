import { ArgumentsHost, Catch, ConflictException } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";

// Postgres aborts one of two transactions that lock the same rows in opposite order (40P01) or that
// cannot be serialized (40001). Nothing was saved, so the request can simply be sent again.
const RETRYABLE = new Set(["40P01", "40001"]);

@Catch()
export class DatabaseConflictFilter extends BaseExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    if (isRetryable(exception)) {
      super.catch(new ConflictException("Another document changed the same records at the same time. Nothing was saved; try again."), host);
      return;
    }
    super.catch(exception, host);
  }
}

function isRetryable(error: unknown): boolean {
  return !!error && typeof error === "object" && "code" in error && RETRYABLE.has(String((error as { code: unknown }).code));
}
