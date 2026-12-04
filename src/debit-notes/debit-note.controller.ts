import { Body, Controller, Delete, Get, Param, Patch, Post, Query, Req } from "@nestjs/common";
import type { AuthUser } from "../rate-limit/document-post.decorator";
import { DocumentPost } from "../rate-limit/document-post.decorator";
import { DebitNoteService } from "./debit-note.service";

@Controller("companies/:companyId/debit-notes")
export class DebitNoteController {
  constructor(private readonly notes: DebitNoteService) {}

  @Get()
  list(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Query() query: unknown) {
    return this.notes.list(request.user.id, companyId, query);
  }

  @Post()
  create(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Body() body: unknown) {
    return this.notes.create(request.user.id, companyId, body);
  }

  @Get(":id")
  get(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.notes.get(request.user.id, companyId, id);
  }

  @Patch(":id")
  update(
    @Req() request: { user: AuthUser },
    @Param("companyId") companyId: string,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    return this.notes.update(request.user.id, companyId, id, body);
  }

  @Delete(":id")
  remove(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.notes.remove(request.user.id, companyId, id);
  }

  @Post(":id/post")
  @DocumentPost()
  post(@Req() request: { user: AuthUser }, @Param("companyId") companyId: string, @Param("id") id: string) {
    return this.notes.post(request.user.id, companyId, id);
  }
}
