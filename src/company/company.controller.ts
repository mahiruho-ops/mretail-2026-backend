import { BadRequestException, Body, Controller, Delete, Get, Param, Patch, Post, Put, Req, Res } from "@nestjs/common";
import type { IncomingMessage } from "node:http";
import { BypassSubscription } from "../billing/subscription.guard";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { CompanyService } from "./company.service";
import { LOGO_MAX_BYTES } from "./logo-image";

type LogoResponse = {
  set(headers: Record<string, string>): void;
  status(code: number): { end(): void };
  send(body: Buffer): void;
};

@Controller("companies")
export class CompanyController {
  constructor(private readonly company: CompanyService) {}

  @Get()
  list(@Req() request: { user: AuthUser }) {
    return this.company.list(request.user.id);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Body() body: unknown) {
    return this.company.create(request.user.id, body);
  }

  @Get(":companyId")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string) {
    return this.company.get(request.user.id, companyId);
  }

  @Patch(":companyId")
  @BypassSubscription()
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Body() body: unknown,
  ) {
    return this.company.update(request.user.id, companyId, body);
  }

  @Put(":companyId/logo")
  async saveLogo(@Req() request: IncomingMessage & { user: AuthUser }, @Param("companyId") companyId: string) {
    return this.company.saveLogo(request.user.id, companyId, await readBody(request, LOGO_MAX_BYTES));
  }

  @Delete(":companyId/logo")
  deleteLogo(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string) {
    return this.company.deleteLogo(request.user.id, companyId);
  }

  @Get(":companyId/logo")
  async logo(
    @Req() request: IncomingMessage & { user: AuthUser },
    @Param("companyId") companyId: string,
    @Res() response: LogoResponse,
  ): Promise<void> {
    const logo = await this.company.logo(request.user.id, companyId);
    response.set({ ETag: logo.etag, "Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff" });
    if (request.headers["if-none-match"] === logo.etag) {
      response.status(304).end();
      return;
    }
    response.set({ "Content-Type": logo.mime, "Content-Length": String(logo.data.length) });
    response.send(logo.data);
  }
}

// The upload is the raw image bytes. Reading the stream here, rather than through a body parser,
// keeps an oversized upload a plain 400 instead of the parser's HTML 413 page.
function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const tooLarge = () => new BadRequestException("Logo must be 512 KB or smaller");
  if (request.readableEnded) return Promise.resolve(Buffer.alloc(0));
  if (Number(request.headers["content-length"]) > limit) {
    request.resume();
    return Promise.reject(tooLarge());
  }
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) chunks.push(chunk);
      else if (size > 8 * limit) request.destroy();
    });
    request.on("end", () => (size > limit ? reject(tooLarge()) : resolve(Buffer.concat(chunks))));
    request.on("error", reject);
    request.on("close", () => {
      if (!request.readableEnded) reject(tooLarge());
    });
  });
}
