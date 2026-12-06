import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { invoiceMatches, invoices, purchaseOrders } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

const approveInvoiceSchema = z.object({
  overrideException: z.boolean().optional().default(false),
  exceptionReason: z.string().trim().max(1000).optional(),
  comments: z.string().trim().max(500).optional(),
});

async function parseOptionalApproveBody(req: Request) {
  const raw = await req.text();
  if (!raw.trim()) return approveInvoiceSchema.parse({});
  try {
    return approveInvoiceSchema.parse(JSON.parse(raw));
  } catch (err) {
    if (err instanceof z.ZodError) throw err;
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid Invoice ID.", 400);
    }

    const body = await parseOptionalApproveBody(req);

    return await withAuthorizedTenant(req, "invoices:approve", async ({ user, tx }) => {
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, parsedId.data), eq(invoices.tenantId, user.tenantId)));

      if (!invoice) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Invoice not found.", 404);
      }

      if (
        invoice.status === "FINANCE_APPROVED" ||
        invoice.status === "HANDED_OFF" ||
        invoice.status === "REJECTED"
      ) {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Invoice '${invoice.internalInvoiceNumber}' in status '${invoice.status}' cannot be approved.`,
          400
        );
      }

      const [latestMatch] = await tx
        .select()
        .from(invoiceMatches)
        .where(
          and(
            eq(invoiceMatches.invoiceId, invoice.id),
            eq(invoiceMatches.tenantId, user.tenantId)
          )
        )
        .orderBy(desc(invoiceMatches.createdAt))
        .limit(1);

      const now = new Date();
      let finalMatch = latestMatch ?? null;
      let exceptionOverridden = false;

      const needsOverride =
        !latestMatch ||
        latestMatch.matchStatus === "DISCREPANCY_FLAGGED" ||
        invoice.status === "UPLOADED" ||
        invoice.status === "EXTRACTED" ||
        invoice.status === "DISCREPANCY_FLAGGED";

      if (needsOverride && latestMatch?.matchStatus !== "OVERRIDDEN") {
        if (!body.overrideException) {
          const message = !latestMatch
            ? `Invoice '${invoice.internalInvoiceNumber}' has not passed 3-way matching yet and cannot be approved without an explicit exception override.`
            : `Invoice '${invoice.internalInvoiceNumber}' has 3-way match discrepancies (${latestMatch.discrepancies.length} issue(s)) and cannot be auto-approved.`;

          throw new AppError(ERROR_CODES.THREE_WAY_MATCH_DISCREPANCY, message, 422, {
            matchStatus: latestMatch?.matchStatus ?? "UNMATCHED",
            discrepancies: latestMatch?.discrepancies ?? [],
          });
        }

        const reason = body.exceptionReason?.trim() ?? "";
        if (reason.length < 10) {
          throw new AppError(
            ERROR_CODES.THREE_WAY_MATCH_DISCREPANCY,
            "Exception override requires an explicit exceptionReason of at least 10 characters.",
            422,
            { field: "exceptionReason", minLength: 10 }
          );
        }

        exceptionOverridden = true;

        if (latestMatch) {
          const [updatedMatch] = await tx
            .update(invoiceMatches)
            .set({
              matchStatus: "OVERRIDDEN",
              exceptionReason: reason,
              resolvedBy: user.userId,
              resolvedAt: now,
            })
            .where(
              and(eq(invoiceMatches.id, latestMatch.id), eq(invoiceMatches.tenantId, user.tenantId))
            )
            .returning();

          finalMatch = updatedMatch;

          await recordAudit(tx, {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            actorRole: user.role,
            action: "INVOICE_EXCEPTION_OVERRIDDEN",
            entityType: "INVOICE",
            entityId: invoice.id,
            beforeState: {
              matchId: latestMatch.id,
              matchStatus: latestMatch.matchStatus,
              discrepancies: latestMatch.discrepancies,
            },
            afterState: {
              matchId: updatedMatch.id,
              matchStatus: updatedMatch.matchStatus,
              exceptionReason: reason,
              resolvedBy: user.userId,
              resolvedAt: now.toISOString(),
            },
            ipAddress: getClientIp(req),
            requestId,
          });
        } else {
          const [createdOverrideMatch] = await tx
            .insert(invoiceMatches)
            .values({
              tenantId: user.tenantId,
              invoiceId: invoice.id,
              purchaseOrderId: invoice.purchaseOrderId,
              grnIds: [],
              matchStatus: "OVERRIDDEN",
              quantityVariance: "0.0000",
              priceVariance: "0.0000",
              taxVariance: "0.0000",
              discrepancies: [
                {
                  type: "UNMATCHED_OVERRIDE",
                  severity: "HIGH",
                  message: "Approved via controlled exception override prior to 3-way match.",
                },
              ],
              exceptionReason: reason,
              resolvedBy: user.userId,
              resolvedAt: now,
            })
            .returning();

          finalMatch = createdOverrideMatch;

          await recordAudit(tx, {
            tenantId: user.tenantId,
            actorUserId: user.userId,
            actorRole: user.role,
            action: "INVOICE_EXCEPTION_OVERRIDDEN",
            entityType: "INVOICE",
            entityId: invoice.id,
            beforeState: { matchStatus: "UNMATCHED" },
            afterState: {
              matchId: createdOverrideMatch.id,
              matchStatus: "OVERRIDDEN",
              exceptionReason: reason,
              resolvedBy: user.userId,
              resolvedAt: now.toISOString(),
            },
            ipAddress: getClientIp(req),
            requestId,
          });
        }
      }

      const [updatedInvoice] = await tx
        .update(invoices)
        .set({
          status: "FINANCE_APPROVED",
          paymentStatus: "SCHEDULED",
          approvedBy: user.userId,
          approvedAt: now,
          updatedAt: now,
        })
        .where(and(eq(invoices.id, invoice.id), eq(invoices.tenantId, user.tenantId)))
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "INVOICE_FINANCE_APPROVED",
        entityType: "INVOICE",
        entityId: invoice.id,
        beforeState: {
          status: invoice.status,
          paymentStatus: invoice.paymentStatus,
          approvedBy: invoice.approvedBy,
        },
        afterState: {
          status: updatedInvoice.status,
          paymentStatus: updatedInvoice.paymentStatus,
          approvedBy: updatedInvoice.approvedBy,
          approvedAt: updatedInvoice.approvedAt?.toISOString() ?? null,
          exceptionOverridden,
          comments: body.comments ?? null,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      const [po] = await tx
        .select({ createdBy: purchaseOrders.createdBy })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.id, invoice.purchaseOrderId),
            eq(purchaseOrders.tenantId, user.tenantId)
          )
        );

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [invoice.uploadedBy, po?.createdBy ?? ""].filter(Boolean),
        title: `Invoice ${invoice.internalInvoiceNumber} Finance Approved`,
        message: exceptionOverridden
          ? `Invoice ${invoice.internalInvoiceNumber} (${invoice.supplierInvoiceNumber}) was approved with controlled exception override and scheduled for payment.`
          : `Invoice ${invoice.internalInvoiceNumber} (${invoice.supplierInvoiceNumber}) passed 3-way match approval and is scheduled for payment.`,
        type: "INVOICE_APPROVED",
        entityType: "INVOICE",
        entityId: invoice.id,
      });

      return ok(
        {
          invoice: updatedInvoice,
          match: finalMatch,
          exceptionOverridden,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
