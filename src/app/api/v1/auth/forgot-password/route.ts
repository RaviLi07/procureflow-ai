import { eq } from "drizzle-orm";
import { z } from "zod";
import { parseJsonBody } from "@/server/auth/guard";
import { generateSecureToken, hashToken } from "@/server/auth/password";
import { assertRateLimit, getClientIp } from "@/server/auth/rate-limit";
import { withSystemDb } from "@/server/db/client";
import { users } from "@/server/db/schema";
import { fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const forgotPasswordSchema = z.object({
  email: z.string().trim().email(),
});

const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const ip = getClientIp(req);
    const body = await parseJsonBody(req, forgotPasswordSchema);
    const email = body.email.toLowerCase();

    assertRateLimit(`forgot-password:${ip}:${email}`, 5, 60_000);

    await withSystemDb(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.email, email));
      if (!user || !user.isActive) {
        return;
      }

      const rawToken = generateSecureToken(32);
      const resetTokenHash = hashToken(rawToken);
      const resetTokenExpiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

      await tx
        .update(users)
        .set({
          resetTokenHash,
          resetTokenExpiresAt,
          updatedAt: new Date(),
        })
        .where(eq(users.id, user.id));

      await recordAudit(tx, {
        tenantId: null,
        actorUserId: user.id,
        actorRole: null,
        action: "AUTH_PASSWORD_RESET_REQUESTED",
        entityType: "user",
        entityId: user.id,
        afterState: { expiresAt: resetTokenExpiresAt.toISOString() },
        ipAddress: ip,
        requestId,
      });
    });

    return ok(
      {
        accepted: true,
        message: "If an account exists for this email, password reset instructions have been generated.",
      },
      { requestId }
    );
  } catch (err) {
    return fail(err, requestId);
  }
}
