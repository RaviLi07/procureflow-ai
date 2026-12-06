import { and, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody } from "@/server/auth/guard";
import { hashPassword, hashToken } from "@/server/auth/password";
import { assertRateLimit, getClientIp } from "@/server/auth/rate-limit";
import { withSystemDb } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const resetPasswordSchema = z
  .object({
    token: z.string().trim().min(16),
    newPassword: z.string().min(8).max(128).optional(),
    password: z.string().min(8).max(128).optional(),
  })
  .refine((data) => Boolean(data.newPassword || data.password), {
    message: "A new password of at least 8 characters is required.",
    path: ["newPassword"],
  });

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const ip = getClientIp(req);
    assertRateLimit(`reset-password:${ip}`, 10, 60_000);

    const body = await parseJsonBody(req, resetPasswordSchema);
    const plainPassword = (body.newPassword ?? body.password)!;
    const resetTokenHash = hashToken(body.token);
    const passwordHash = await hashPassword(plainPassword);

    await withSystemDb(async (tx) => {
      const now = new Date();
      const [user] = await tx
        .select()
        .from(users)
        .where(
          and(
            eq(users.resetTokenHash, resetTokenHash),
            gt(users.resetTokenExpiresAt, now)
          )
        );

      if (!user || !user.isActive) {
        throw new AppError(
          ERROR_CODES.UNAUTHORIZED,
          "Invalid or expired password reset token.",
          400
        );
      }

      await tx
        .update(users)
        .set({
          passwordHash,
          resetTokenHash: null,
          resetTokenExpiresAt: null,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));

      await recordAudit(tx, {
        tenantId: null,
        actorUserId: user.id,
        actorRole: null,
        action: "AUTH_PASSWORD_RESET",
        entityType: "user",
        entityId: user.id,
        ipAddress: ip,
        requestId,
      });
    });

    return ok({ reset: true }, { requestId });
  } catch (err) {
    return fail(err, requestId);
  }
}
