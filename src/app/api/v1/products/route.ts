import { eq, asc } from "drizzle-orm";
import { z } from "zod";
import { withAuthorizedTenant, parseJsonBody } from "@/server/auth/guard";
import { products, productCategories } from "@/server/db/schema";
import { ok, fail, getRequestId, AppError } from "@/server/http/response";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { money, qty } from "@/lib/decimal";

const createProductSchema = z.object({
  sku: z.string().trim().min(2).max(60),
  name: z.string().trim().min(2).max(200),
  description: z.string().trim().max(1000).optional(),
  categoryId: z.string().uuid(),
  unitOfMeasure: z.string().trim().min(1).max(30),
  hsnSacCode: z.string().trim().max(20).optional(),
  defaultTaxRate: z.union([z.number(), z.string()]).default("18"),
  standardUnitCost: z.union([z.number(), z.string()]).default("0"),
  reorderLevel: z.union([z.number(), z.string()]).default("0"),
  reorderQuantity: z.union([z.number(), z.string()]).default("0"),
  isBatchTracked: z.boolean().default(false),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "requisitions:read", async ({ user, tx }) => {
      const rows = await tx
        .select({
          id: products.id,
          sku: products.sku,
          name: products.name,
          description: products.description,
          categoryId: products.categoryId,
          categoryName: productCategories.name,
          unitOfMeasure: products.unitOfMeasure,
          hsnSacCode: products.hsnSacCode,
          defaultTaxRate: products.defaultTaxRate,
          standardUnitCost: products.standardUnitCost,
          reorderLevel: products.reorderLevel,
          reorderQuantity: products.reorderQuantity,
          isBatchTracked: products.isBatchTracked,
          isActive: products.isActive,
        })
        .from(products)
        .leftJoin(productCategories, eq(products.categoryId, productCategories.id))
        .where(eq(products.tenantId, user.tenantId))
        .orderBy(asc(products.name));

      return ok(rows, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "inventory:manage", async ({ user, tx }) => {
      const body = await parseJsonBody(req, createProductSchema);
      const [cat] = await tx
        .select()
        .from(productCategories)
        .where(eq(productCategories.id, body.categoryId));
      if (!cat) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Product category not found.", 404);
      }
      const [created] = await tx
        .insert(products)
        .values({
          tenantId: user.tenantId,
          sku: body.sku.toUpperCase(),
          name: body.name,
          description: body.description ?? null,
          categoryId: body.categoryId,
          unitOfMeasure: body.unitOfMeasure.toUpperCase(),
          hsnSacCode: body.hsnSacCode ?? null,
          defaultTaxRate: money(body.defaultTaxRate),
          standardUnitCost: money(body.standardUnitCost),
          reorderLevel: qty(body.reorderLevel),
          reorderQuantity: qty(body.reorderQuantity),
          isBatchTracked: body.isBatchTracked,
        })
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "PRODUCT_CREATED",
        entityType: "PRODUCT",
        entityId: created.id,
        afterState: created as unknown as Record<string, unknown>,
        requestId,
      });

      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
