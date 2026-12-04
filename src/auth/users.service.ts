import { Injectable } from "@nestjs/common";
import { Database } from "../db/database";
import type { AuthUser } from "../rate-limit/document-post.decorator";

@Injectable()
export class UsersService {
  constructor(private readonly database: Database) {}

  async touch(user: AuthUser): Promise<void> {
    await this.database.pool.query(
      `INSERT INTO app_users (id, email, full_name, first_seen_at, last_seen_at)
       VALUES ($1, $2, $3, now(), now())
       ON CONFLICT (id) DO UPDATE
       SET email = EXCLUDED.email,
           full_name = EXCLUDED.full_name,
           last_seen_at = CASE
             WHEN app_users.last_seen_at <= now() - interval '5 minutes' THEN now()
             ELSE app_users.last_seen_at
           END
       WHERE app_users.email IS DISTINCT FROM EXCLUDED.email
          OR app_users.full_name IS DISTINCT FROM EXCLUDED.full_name
          OR app_users.last_seen_at <= now() - interval '5 minutes'`,
      [user.id, user.email, user.fullName],
    );
  }
}
