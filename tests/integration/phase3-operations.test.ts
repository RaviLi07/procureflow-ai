import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

process.env.PGLITE_DATA_DIR = "memory://";

import {
  ensureMigrated,
  resetDbSingletonForTests,
  withSystemDb,
  withTenantContext,
} from "@/server/db/client";
import { DEMO_PASSWORD, seedDatabase } from "@/server/db/seed";
import {
  departments,
  goodsReceiptItems,
  goodsReceipts,
  invoiceItems,
  invoiceMatches,
  invoices,
  poItems,
  products,
  purchaseOrders,
  stockMovements,
  suppliers,
  tenants,
  warehouses,
} from "@/server/db/schema";
import { resetRateLimits } from "@/server/auth/rate-limit";

// Auth & Phase 2 setup route handlers
import { POST as loginPost } from "@/app/api/v1/auth/login/route";
import { POST as requisitionsPost } from "@/app/api/v1/requisitions/route";
import { POST as requisitionSubmitPost } from "@/app/api/v1/requisitions/[id]/submit/route";
import { POST as approvalStepDecidePost } from "@/app/api/v1/approvals/[stepId]/decide/route";
import { POST as rfqsPost } from "@/app/api/v1/rfqs/route";
import { POST as rfqPublishPost } from "@/app/api/v1/rfqs/[id]/publish/route";
import { POST as rfqQuotationsPost } from "@/app/api/v1/rfqs/[id]/quotations/route";
import { POST as rfqAwardPost } from "@/app/api/v1/rfqs/[id]/award/route";
import { GET as purchaseOrderByIdGet } from "@/app/api/v1/purchase-orders/[id]/route";
import { POST as purchaseOrderApprovePost } from "@/app/api/v1/purchase-orders/[id]/approve/route";
import { POST as purchaseOrderIssuePost } from "@/app/api/v1/purchase-orders/[id]/issue/route";

// Phase 3 route handlers
import { GET as inventoryBalancesGet } from "@/app/api/v1/inventory/balances/route";
import { GET as inventoryLedgerGet } from "@/app/api/v1/inventory/ledger/route";
import { GET as reorderAlertsGet } from "@/app/api/v1/inventory/reorder-alerts/route";
import { POST as inventoryTransfersPost } from "@/app/api/v1/inventory/transfers/route";
import { POST as inventoryAdjustmentsPost } from "@/app/api/v1/inventory/adjustments/route";
import { GET as grnsGet, POST as grnsPost } from "@/app/api/v1/grns/route";
import { GET as grnByIdGet } from "@/app/api/v1/grns/[id]/route";
import { POST as grnPostRoute } from "@/app/api/v1/grns/[id]/post/route";
import { GET as invoicesGet, POST as invoicesPost } from "@/app/api/v1/invoices/route";
import { GET as invoiceByIdGet } from "@/app/api/v1/invoices/[id]/route";
import { POST as invoiceOcrExtractPost } from "@/app/api/v1/invoices/ocr-extract/route";
import { POST as invoiceMatchPost } from "@/app/api/v1/invoices/[id]/match/route";
import { POST as invoiceApprovePost } from "@/app/api/v1/invoices/[id]/approve/route";
import { POST as invoiceRejectPost } from "@/app/api/v1/invoices/[id]/reject/route";
import { POST as invoiceErpHandoffPost } from "@/app/api/v1/invoices/[id]/erp-handoff/route";

function jsonReq(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Request {
  return new Request(url, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function authHeader(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function idCtx(id: string) {
  return { params: Promise.resolve({ id }) };
}

function stepCtx(stepId: string) {
  return { params: Promise.resolve({ stepId }) };
}

async function loginAs(email: string, password = DEMO_PASSWORD): Promise<string> {
  const res = await loginPost(
    jsonReq("http://localhost/api/v1/auth/login", "POST", { email, password })
  );
  const payload = await res.json();
  expect(res.status).toBe(200);
  expect(payload.success).toBe(true);
  return payload.data.token as string;
}

/**
 * Creates, approves, quotes, awards, and issues an AlphaCorp PO via real API routes
 * for 20 units of batch-tracked ALP-STL-001 @ 4500.0000 INR + 18% GST.
 */
async function createAndIssueSteelPo(params: {
  departmentId: string;
  warehouseId: string;
  productId: string;
  supplierId: string;
  buyerToken: string;
  deptMgrToken: string;
  procMgrToken: string;
  supplierToken: string;
}) {
  const prRes = await requisitionsPost(
    jsonReq(
      "http://localhost/api/v1/requisitions",
      "POST",
      {
        title: "Phase 3 Steel Sheet Replenishment",
        departmentId: params.departmentId,
        warehouseId: params.warehouseId,
        justification: "Seeded PO for Phase 3 GRN & 3-Way Match verification",
        requiredDeliveryDate: "2026-12-30",
        currency: "INR",
        items: [
          {
            productId: params.productId,
            quantity: 20,
            estimatedUnitPrice: 4500,
          },
        ],
      },
      authHeader(params.buyerToken)
    )
  );
  expect(prRes.status).toBe(201);
  const prBody = await prRes.json();
  const prId: string = prBody.data.id;
  const reqItemId: string = prBody.data.items[0].id;

  const submitRes = await requisitionSubmitPost(
    jsonReq(
      `http://localhost/api/v1/requisitions/${prId}/submit`,
      "POST",
      undefined,
      authHeader(params.buyerToken)
    ),
    idCtx(prId)
  );
  expect(submitRes.status).toBe(200);
  const submitBody = await submitRes.json();
  const stepId: string = submitBody.data.approvalSteps[0].id;

  const approveStepRes = await approvalStepDecidePost(
    jsonReq(
      `http://localhost/api/v1/approvals/${stepId}/decide`,
      "POST",
      { decision: "APPROVED", comments: "Approved for sourcing" },
      authHeader(params.deptMgrToken)
    ),
    stepCtx(stepId)
  );
  expect(approveStepRes.status).toBe(200);
  expect((await approveStepRes.json()).data.entityStatus).toBe("APPROVED");

  const rfqRes = await rfqsPost(
    jsonReq(
      "http://localhost/api/v1/rfqs",
      "POST",
      {
        requisitionId: prId,
        title: "RFQ Steel Sheet 304 (20 Units)",
        submissionDeadline: "2027-12-20T18:00:00.000Z",
        supplierIds: [params.supplierId],
      },
      authHeader(params.procMgrToken)
    )
  );
  expect(rfqRes.status).toBe(201);
  const rfqId: string = (await rfqRes.json()).data.id;

  const pubRes = await rfqPublishPost(
    jsonReq(
      `http://localhost/api/v1/rfqs/${rfqId}/publish`,
      "POST",
      undefined,
      authHeader(params.procMgrToken)
    ),
    idCtx(rfqId)
  );
  expect(pubRes.status).toBe(200);

  const quoteRes = await rfqQuotationsPost(
    jsonReq(
      `http://localhost/api/v1/rfqs/${rfqId}/quotations`,
      "POST",
      {
        freightAmount: 0,
        additionalCharges: 0,
        deliveryLeadDays: 5,
        paymentTerms: "Net 30",
        warrantyMonths: 12,
        validUntil: "2027-12-31",
        items: [
          {
            requisitionItemId: reqItemId,
            quantity: 20,
            unitPrice: 4500,
            taxRate: 18,
          },
        ],
      },
      authHeader(params.supplierToken)
    ),
    idCtx(rfqId)
  );
  expect(quoteRes.status).toBe(201);
  const quoteId: string = (await quoteRes.json()).data.id;

  const awardRes = await rfqAwardPost(
    jsonReq(
      `http://localhost/api/v1/rfqs/${rfqId}/award`,
      "POST",
      {
        quotationId: quoteId,
        deliveryTerms: "CIF Mumbai Central Plant Warehouse",
      },
      authHeader(params.procMgrToken)
    ),
    idCtx(rfqId)
  );
  expect(awardRes.status).toBe(201);
  const awardBody = await awardRes.json();
  const poId: string = awardBody.data.purchaseOrder.id;
  const poNumber: string = awardBody.data.purchaseOrder.poNumber;
  const poItemId: string = awardBody.data.poItems[0].id;

  const poApproveRes = await purchaseOrderApprovePost(
    jsonReq(
      `http://localhost/api/v1/purchase-orders/${poId}/approve`,
      "POST",
      { comments: "PO verified" },
      authHeader(params.procMgrToken)
    ),
    idCtx(poId)
  );
  expect(poApproveRes.status).toBe(200);

  const poIssueRes = await purchaseOrderIssuePost(
    jsonReq(
      `http://localhost/api/v1/purchase-orders/${poId}/issue`,
      "POST",
      undefined,
      authHeader(params.procMgrToken)
    ),
    idCtx(poId)
  );
  expect(poIssueRes.status).toBe(200);
  expect((await poIssueRes.json()).data.status).toBe("ISSUED");

  return { poId, poNumber, poItemId };
}

describe("Phase 3: Operations (GRN, Immutable Stock Ledger, 3-Way Match & ERP Handoff)", () => {
  let alphaTenantId = "";
  let betaTenantId = "";
  let alphaOpsDeptId = "";
  let alphaWh1Id = "";
  let alphaWh2Id = "";
  let alphaSteelProductId = "";
  let alphaLaptopProductId = "";
  let alphaBearingProductId = "";
  let alphaSup1Id = "";
  let alphaSup1Gstin = "";

  // Auth tokens
  let alphaBuyerToken = "";
  let alphaDeptMgrToken = "";
  let alphaProcMgrToken = "";
  let alphaWarehouseToken = "";
  let alphaFinanceToken = "";
  let alphaAdminToken = "";
  let alphaSup1Token = "";
  let betaAdminToken = "";
  let betaBuyerToken = "";

  // Issued PO for 20 units of ALP-STL-001 @ 4500
  let poId = "";
  let poNumber = "";
  let poItemId = "";

  // Shared artifacts created during tests
  let grn1Id = "";
  let grnOverId = "";
  let grnDraftForRbacId = "";
  let mismatchedInvoiceId = "";
  let cleanInvoiceId = "";
  const batchNumber = "BATCH-STL-2026-01";

  beforeAll(async () => {
    await resetDbSingletonForTests();
    await ensureMigrated();
    await seedDatabase();

    await withSystemDb(async (db) => {
      const [alpha] = await db.select().from(tenants).where(eq(tenants.slug, "alphacorp"));
      const [beta] = await db.select().from(tenants).where(eq(tenants.slug, "betaindustries"));
      alphaTenantId = alpha.id;
      betaTenantId = beta.id;

      const [opsDept] = await db
        .select()
        .from(departments)
        .where(and(eq(departments.tenantId, alphaTenantId), eq(departments.code, "OPS")));
      alphaOpsDeptId = opsDept.id;

      const alphaWarehouses = await db
        .select()
        .from(warehouses)
        .where(eq(warehouses.tenantId, alphaTenantId));
      alphaWh1Id = alphaWarehouses.find((w) => w.code === "WH-MUM-01")!.id;
      alphaWh2Id = alphaWarehouses.find((w) => w.code === "WH-PUN-02")!.id;

      const alphaProducts = await db
        .select()
        .from(products)
        .where(eq(products.tenantId, alphaTenantId));
      alphaSteelProductId = alphaProducts.find((p) => p.sku === "ALP-STL-001")!.id;
      alphaLaptopProductId = alphaProducts.find((p) => p.sku === "ALP-LAP-002")!.id;
      alphaBearingProductId = alphaProducts.find((p) => p.sku === "ALP-BRG-003")!.id;

      const [sup1] = await db
        .select()
        .from(suppliers)
        .where(
          and(eq(suppliers.tenantId, alphaTenantId), eq(suppliers.email, "supplier1@alphacorp.demo"))
        );
      alphaSup1Id = sup1.id;
      alphaSup1Gstin = sup1.gstin!;
    });

    resetRateLimits();
    alphaBuyerToken = await loginAs("buyer@alphacorp.demo");
    alphaDeptMgrToken = await loginAs("deptmgr@alphacorp.demo");
    alphaProcMgrToken = await loginAs("procurement@alphacorp.demo");
    alphaWarehouseToken = await loginAs("warehouse@alphacorp.demo");
    alphaFinanceToken = await loginAs("finance@alphacorp.demo");
    alphaAdminToken = await loginAs("admin@alphacorp.demo");
    alphaSup1Token = await loginAs("supplier1@alphacorp.demo");
    betaAdminToken = await loginAs("admin@betaindustries.demo");
    betaBuyerToken = await loginAs("buyer@betaindustries.demo");

    const issuedPo = await createAndIssueSteelPo({
      departmentId: alphaOpsDeptId,
      warehouseId: alphaWh1Id,
      productId: alphaSteelProductId,
      supplierId: alphaSup1Id,
      buyerToken: alphaBuyerToken,
      deptMgrToken: alphaDeptMgrToken,
      procMgrToken: alphaProcMgrToken,
      supplierToken: alphaSup1Token,
    });
    poId = issuedPo.poId;
    poNumber = issuedPo.poNumber;
    poItemId = issuedPo.poItemId;
  });

  beforeEach(() => {
    resetRateLimits();
  });

  afterAll(async () => {
    await resetDbSingletonForTests();
  });

  describe("1. GRN & Immutable Stock Ledger", () => {
    it("creates a GRN in DRAFT (10 received, 8 accepted, 1 damaged, 1 rejected) leaving stock balance at 0", async () => {
      const createRes = await grnsPost(
        jsonReq(
          "http://localhost/api/v1/grns",
          "POST",
          {
            purchaseOrderId: poId,
            warehouseId: alphaWh1Id,
            deliveryChallanNumber: "DC-2026-001",
            notes: "Partial batch delivery 1",
            items: [
              {
                poItemId,
                quantityReceived: 10,
                quantityAccepted: 8,
                quantityDamaged: 1,
                quantityRejected: 1,
                batchNumber,
                notes: "1 sheet bent in transit, 1 failed thickness check",
              },
            ],
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(createRes.status).toBe(201);
      const createBody = await createRes.json();
      expect(createBody.success).toBe(true);
      expect(createBody.data.status).toBe("DRAFT");
      expect(createBody.data.items).toHaveLength(1);
      expect(createBody.data.items[0].quantityAccepted).toBe("8.0000");
      grn1Id = createBody.data.id;

      // Stock balance MUST remain 0 while GRN is DRAFT
      const balRes = await inventoryBalancesGet(
        jsonReq(
          `http://localhost/api/v1/inventory/balances?productId=${alphaSteelProductId}`,
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      expect(balRes.status).toBe(200);
      const balBody = await balRes.json();
      expect(balBody.data.items).toHaveLength(0);
      expect(balBody.data.summary.totalQuantity).toBe("0.0000");

      // PO status and po_items.quantityReceived must remain untouched
      const poRes = await purchaseOrderByIdGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${poId}`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(poId)
      );
      expect(poRes.status).toBe(200);
      const poBody = await poRes.json();
      expect(poBody.data.status).toBe("ISSUED");
      expect(poBody.data.items[0].quantityReceived).toBe("0.0000");
    });

    it("posts the DRAFT GRN -> transitions PO to PARTIALLY_RECEIVED, adds 8 to WH1 ledger, and updates po_items.quantityReceived = 8", async () => {
      const postRes = await grnPostRoute(
        jsonReq(
          `http://localhost/api/v1/grns/${grn1Id}/post`,
          "POST",
          undefined,
          authHeader(alphaWarehouseToken)
        ),
        idCtx(grn1Id)
      );
      expect(postRes.status).toBe(200);
      const postBody = await postRes.json();
      expect(postBody.data.status).toBe("POSTED");
      expect(postBody.data.purchaseOrderStatus).toBe("PARTIALLY_RECEIVED");
      expect(postBody.data.stockMovements).toHaveLength(1);
      expect(postBody.data.stockMovements[0].movementType).toBe("GRN_RECEIPT");
      expect(postBody.data.stockMovements[0].quantityDelta).toBe("8.0000");
      expect(postBody.data.stockMovements[0].balanceAfter).toBe("8.0000");

      // Check PO detail & po_items.quantityReceived
      const poRes = await purchaseOrderByIdGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${poId}`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(poId)
      );
      expect(poRes.status).toBe(200);
      const poBody = await poRes.json();
      expect(poBody.data.status).toBe("PARTIALLY_RECEIVED");
      expect(poBody.data.items[0].quantityReceived).toBe("8.0000");

      // Check Warehouse 1 stock balance
      const balRes = await inventoryBalancesGet(
        jsonReq(
          `http://localhost/api/v1/inventory/balances?warehouseId=${alphaWh1Id}&productId=${alphaSteelProductId}`,
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      expect(balRes.status).toBe(200);
      const balBody = await balRes.json();
      expect(balBody.data.items).toHaveLength(1);
      expect(balBody.data.items[0].quantityOnHand).toBe("8.0000");
      expect(balBody.data.items[0].batchNumber).toBe(batchNumber);
      expect(balBody.data.summary.totalQuantity).toBe("8.0000");
    });

    it("rejects over-receipt (15 accepted when only 12 remain) with 422", async () => {
      const createOverRes = await grnsPost(
        jsonReq(
          "http://localhost/api/v1/grns",
          "POST",
          {
            purchaseOrderId: poId,
            warehouseId: alphaWh1Id,
            deliveryChallanNumber: "DC-2026-OVER",
            items: [
              {
                poItemId,
                quantityReceived: 15,
                quantityAccepted: 15,
                quantityDamaged: 0,
                quantityRejected: 0,
                batchNumber,
              },
            ],
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(createOverRes.status).toBe(201);
      grnOverId = (await createOverRes.json()).data.id;

      const postOverRes = await grnPostRoute(
        jsonReq(
          `http://localhost/api/v1/grns/${grnOverId}/post`,
          "POST",
          undefined,
          authHeader(alphaWarehouseToken)
        ),
        idCtx(grnOverId)
      );
      expect(postOverRes.status).toBe(422);
      const postOverBody = await postOverRes.json();
      expect(postOverBody.success).toBe(false);
      expect(postOverBody.error.code).toBe("INVALID_STATE_TRANSITION");

      // Balance remains 8.0000
      const balRes = await inventoryBalancesGet(
        jsonReq(
          `http://localhost/api/v1/inventory/balances?warehouseId=${alphaWh1Id}&productId=${alphaSteelProductId}`,
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      expect((await balRes.json()).data.summary.totalQuantity).toBe("8.0000");
    });

    it("handles concurrent GRN posts for remaining 12 accepted (only 1 succeeds, other fails 422), transitions PO to RECEIVED & balance to 20", async () => {
      // Create two competing DRAFT GRNs, each trying to receive the remaining 12 units
      const [draftARes, draftBRes] = await Promise.all([
        grnsPost(
          jsonReq(
            "http://localhost/api/v1/grns",
            "POST",
            {
              purchaseOrderId: poId,
              warehouseId: alphaWh1Id,
              deliveryChallanNumber: "DC-2026-002A",
              items: [
                {
                  poItemId,
                  quantityReceived: 12,
                  quantityAccepted: 12,
                  quantityDamaged: 0,
                  quantityRejected: 0,
                  batchNumber,
                },
              ],
            },
            authHeader(alphaWarehouseToken)
          )
        ),
        grnsPost(
          jsonReq(
            "http://localhost/api/v1/grns",
            "POST",
            {
              purchaseOrderId: poId,
              warehouseId: alphaWh1Id,
              deliveryChallanNumber: "DC-2026-002B",
              items: [
                {
                  poItemId,
                  quantityReceived: 12,
                  quantityAccepted: 12,
                  quantityDamaged: 0,
                  quantityRejected: 0,
                  batchNumber,
                },
              ],
            },
            authHeader(alphaWarehouseToken)
          )
        ),
      ]);

      expect(draftARes.status).toBe(201);
      expect(draftBRes.status).toBe(201);
      const grnAId = (await draftARes.json()).data.id as string;
      const grnBId = (await draftBRes.json()).data.id as string;

      // Attempt concurrent posting
      const [postARes, postBRes] = await Promise.all([
        grnPostRoute(
          jsonReq(
            `http://localhost/api/v1/grns/${grnAId}/post`,
            "POST",
            undefined,
            authHeader(alphaWarehouseToken)
          ),
          idCtx(grnAId)
        ),
        grnPostRoute(
          jsonReq(
            `http://localhost/api/v1/grns/${grnBId}/post`,
            "POST",
            undefined,
            authHeader(alphaWarehouseToken)
          ),
          idCtx(grnBId)
        ),
      ]);

      const statuses = [postARes.status, postBRes.status].sort((a, b) => a - b);
      expect(statuses).toEqual([200, 422]);

      const winnerRes = postARes.status === 200 ? postARes : postBRes;
      const loserRes = postARes.status === 422 ? postARes : postBRes;
      grnDraftForRbacId = postARes.status === 422 ? grnAId : grnBId;

      const winnerBody = await winnerRes.json();
      expect(winnerBody.data.status).toBe("POSTED");
      expect(winnerBody.data.purchaseOrderStatus).toBe("RECEIVED");

      const loserBody = await loserRes.json();
      expect(loserBody.error.code).toBe("INVALID_STATE_TRANSITION");

      // Verify PO status is RECEIVED and po_items.quantityReceived is 20.0000
      const poRes = await purchaseOrderByIdGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${poId}`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(poId)
      );
      const poBody = await poRes.json();
      expect(poBody.data.status).toBe("RECEIVED");
      expect(poBody.data.items[0].quantityReceived).toBe("20.0000");

      // Verify total WH1 balance is 20.0000
      const balRes = await inventoryBalancesGet(
        jsonReq(
          `http://localhost/api/v1/inventory/balances?warehouseId=${alphaWh1Id}&productId=${alphaSteelProductId}`,
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      const balBody = await balRes.json();
      expect(balBody.data.items[0].quantityOnHand).toBe("20.0000");
      expect(balBody.data.summary.totalQuantity).toBe("20.0000");
    });

    it("rejects direct UPDATE and DELETE on stock_movements via PostgreSQL append-only trigger", async () => {
      await expect(
        withSystemDb(async (db) => {
          await db.execute(
            sql`UPDATE stock_movements SET quantity_delta = 999 WHERE tenant_id = ${alphaTenantId}::uuid`
          );
        })
      ).rejects.toThrow(/append-only/i);

      await expect(
        withSystemDb(async (db) => {
          await db.execute(
            sql`DELETE FROM stock_movements WHERE tenant_id = ${alphaTenantId}::uuid`
          );
        })
      ).rejects.toThrow(/append-only/i);
    });

    it("transfers 5 units WH1 -> WH2 atomically (TRANSFER_OUT / TRANSFER_IN) and rejects over-transfer (999) with 422 INSUFFICIENT_STOCK", async () => {
      const transferRes = await inventoryTransfersPost(
        jsonReq(
          "http://localhost/api/v1/inventory/transfers",
          "POST",
          {
            sourceWarehouseId: alphaWh1Id,
            destinationWarehouseId: alphaWh2Id,
            productId: alphaSteelProductId,
            quantity: 5,
            batchNumber,
            reason: "Supply Pune assembly line",
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(transferRes.status).toBe(201);
      const transferBody = await transferRes.json();
      expect(transferBody.data.transferOut.movementType).toBe("TRANSFER_OUT");
      expect(transferBody.data.transferOut.quantityDelta).toBe("-5.0000");
      expect(transferBody.data.transferOut.balanceAfter).toBe("15.0000");
      expect(transferBody.data.transferIn.movementType).toBe("TRANSFER_IN");
      expect(transferBody.data.transferIn.quantityDelta).toBe("5.0000");
      expect(transferBody.data.transferIn.balanceAfter).toBe("5.0000");

      // Check balances across both warehouses
      const balRes = await inventoryBalancesGet(
        jsonReq(
          `http://localhost/api/v1/inventory/balances?productId=${alphaSteelProductId}`,
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      expect(balRes.status).toBe(200);
      const balBody = await balRes.json();
      const wh1Row = (balBody.data.items as Array<{ warehouseId: string; quantityOnHand: string }>).find(
        (r) => r.warehouseId === alphaWh1Id
      );
      const wh2Row = (balBody.data.items as Array<{ warehouseId: string; quantityOnHand: string }>).find(
        (r) => r.warehouseId === alphaWh2Id
      );
      expect(wh1Row?.quantityOnHand).toBe("15.0000");
      expect(wh2Row?.quantityOnHand).toBe("5.0000");
      expect(balBody.data.summary.totalQuantity).toBe("20.0000");

      // Check ledger records both TRANSFER_OUT and TRANSFER_IN
      const ledgerRes = await inventoryLedgerGet(
        jsonReq(
          `http://localhost/api/v1/inventory/ledger?productId=${alphaSteelProductId}`,
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      expect(ledgerRes.status).toBe(200);
      const ledgerRows = (await ledgerRes.json()).data as Array<{ movementType: string }>;
      expect(ledgerRows.some((m) => m.movementType === "TRANSFER_OUT")).toBe(true);
      expect(ledgerRows.some((m) => m.movementType === "TRANSFER_IN")).toBe(true);

      // Over-transfer (999 units) fails with 422 INSUFFICIENT_STOCK
      const overTransferRes = await inventoryTransfersPost(
        jsonReq(
          "http://localhost/api/v1/inventory/transfers",
          "POST",
          {
            sourceWarehouseId: alphaWh1Id,
            destinationWarehouseId: alphaWh2Id,
            productId: alphaSteelProductId,
            quantity: 999,
            batchNumber,
            reason: "Excessive transfer test",
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(overTransferRes.status).toBe(422);
      const overTransferBody = await overTransferRes.json();
      expect(overTransferBody.success).toBe(false);
      expect(overTransferBody.error.code).toBe("INSUFFICIENT_STOCK");
    });

    it("reflects reorder alerts dynamically against reorderLevel and supports stock adjustments", async () => {
      // ALP-STL-001 has 20 total on hand vs reorderLevel 25 -> BELOW_REORDER
      // ALP-LAP-002 (reorderLevel 5) & ALP-BRG-003 (reorderLevel 15) have 0 -> OUT_OF_STOCK
      const alertsRes1 = await reorderAlertsGet(
        jsonReq(
          "http://localhost/api/v1/inventory/reorder-alerts",
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      expect(alertsRes1.status).toBe(200);
      const alerts1 = (await alertsRes1.json()).data as Array<{
        productId: string;
        sku: string;
        totalOnHand: string;
        reorderLevel: string;
        shortageQuantity: string;
        severity: string;
      }>;
      const stlAlert1 = alerts1.find((a) => a.productId === alphaSteelProductId);
      const lapAlert1 = alerts1.find((a) => a.productId === alphaLaptopProductId);
      const brgAlert1 = alerts1.find((a) => a.productId === alphaBearingProductId);

      expect(stlAlert1).toBeDefined();
      expect(stlAlert1?.severity).toBe("BELOW_REORDER");
      expect(stlAlert1?.totalOnHand).toBe("20.0000");
      expect(stlAlert1?.reorderLevel).toBe("25.0000");
      expect(stlAlert1?.shortageQuantity).toBe("5.0000");
      expect(lapAlert1?.severity).toBe("OUT_OF_STOCK");
      expect(brgAlert1?.severity).toBe("OUT_OF_STOCK");

      // Adjust +5 into WH1 -> total 25 == reorderLevel -> AT_REORDER
      const adjInRes = await inventoryAdjustmentsPost(
        jsonReq(
          "http://localhost/api/v1/inventory/adjustments",
          "POST",
          {
            warehouseId: alphaWh1Id,
            productId: alphaSteelProductId,
            adjustmentType: "ADJUSTMENT_IN",
            quantity: 5,
            batchNumber,
            reason: "Cycle count found 5 surplus sheets",
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(adjInRes.status).toBe(201);

      const alertsRes2 = await reorderAlertsGet(
        jsonReq(
          "http://localhost/api/v1/inventory/reorder-alerts?severity=AT_REORDER",
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      expect(alertsRes2.status).toBe(200);
      const alerts2 = (await alertsRes2.json()).data as Array<{ productId: string; severity: string }>;
      expect(alerts2.some((a) => a.productId === alphaSteelProductId && a.severity === "AT_REORDER")).toBe(true);

      // Adjust +1 more -> total 26 > 25 -> cleared from reorder alerts
      const adjInMoreRes = await inventoryAdjustmentsPost(
        jsonReq(
          "http://localhost/api/v1/inventory/adjustments",
          "POST",
          {
            warehouseId: alphaWh1Id,
            productId: alphaSteelProductId,
            adjustmentType: "ADJUSTMENT_IN",
            quantity: 1,
            batchNumber,
            reason: "Additional unit reconciliation",
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(adjInMoreRes.status).toBe(201);

      const alertsRes3 = await reorderAlertsGet(
        jsonReq(
          "http://localhost/api/v1/inventory/reorder-alerts",
          "GET",
          undefined,
          authHeader(alphaWarehouseToken)
        )
      );
      const alerts3 = (await alertsRes3.json()).data as Array<{ productId: string }>;
      expect(alerts3.some((a) => a.productId === alphaSteelProductId)).toBe(false);

      // Adjust -6 back out so stock returns to 20 (15 in WH1, 5 in WH2)
      const adjOutRes = await inventoryAdjustmentsPost(
        jsonReq(
          "http://localhost/api/v1/inventory/adjustments",
          "POST",
          {
            warehouseId: alphaWh1Id,
            productId: alphaSteelProductId,
            adjustmentType: "ADJUSTMENT_OUT",
            quantity: 6,
            batchNumber,
            reason: "Revert cycle count variance",
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(adjOutRes.status).toBe(201);
      expect((await adjOutRes.json()).data.balanceAfter).toBe("15.0000");

      // Over-adjustment out (500 units) -> 422 INSUFFICIENT_STOCK
      const overAdjOutRes = await inventoryAdjustmentsPost(
        jsonReq(
          "http://localhost/api/v1/inventory/adjustments",
          "POST",
          {
            warehouseId: alphaWh1Id,
            productId: alphaSteelProductId,
            adjustmentType: "ADJUSTMENT_OUT",
            quantity: 500,
            batchNumber,
            reason: "Intentional over-adjustment test",
          },
          authHeader(alphaWarehouseToken)
        )
      );
      expect(overAdjOutRes.status).toBe(422);
      expect((await overAdjOutRes.json()).error.code).toBe("INSUFFICIENT_STOCK");
    });
  });

  describe("2. Invoice OCR, Duplicate Protection, 3-Way Match & ERP Handoff", () => {
    it("parses raw invoice text via POST /api/v1/invoices/ocr-extract and strips <script> tags", async () => {
      const maliciousRawInvoice = [
        `<script>alert("xss-attack")</script>`,
        `TAX INVOICE`,
        `Supplier Invoice No: APEX-OCR-2026-01`,
        `GSTIN: ${alphaSup1Gstin}`,
        `PO Number: ${poNumber}`,
        `Invoice Date: 2026-12-01`,
        `Due Date: 2026-12-31`,
        `1 | Industrial Steel Sheet 304 Grade | 20 | 4500.00 | 18%`,
        `Subtotal: INR 90,000.00`,
        `Total Tax: INR 16,200.00`,
        `Grand Total: INR 1,06,200.00`,
        `<script src="https://evil.example/steal.js"></script>`,
      ].join("\n");

      const ocrRes = await invoiceOcrExtractPost(
        jsonReq(
          "http://localhost/api/v1/invoices/ocr-extract",
          "POST",
          {
            rawText: maliciousRawInvoice,
            fileName: "apex-invoice<script>x</script>.txt",
          },
          authHeader(alphaFinanceToken)
        )
      );
      expect(ocrRes.status).toBe(200);
      const ocrBody = await ocrRes.json();
      expect(ocrBody.success).toBe(true);

      const data = ocrBody.data;
      expect(data.sanitizedText).not.toMatch(/<script/i);
      expect(data.sanitizedText).not.toContain("alert(");
      expect(data.fileName).not.toMatch(/<script/i);
      expect(data.supplierInvoiceNumber).toBe("APEX-OCR-2026-01");
      expect(data.supplierGstin).toBe(alphaSup1Gstin);
      expect(data.poNumber).toBe(poNumber);
      expect(data.invoiceDate).toBe("2026-12-01");
      expect(data.dueDate).toBe("2026-12-31");
      expect(data.subtotalAmount).toBe("90000.0000");
      expect(data.taxAmount).toBe("16200.0000");
      expect(data.totalAmount).toBe("106200.0000");
      expect(data.items).toHaveLength(1);
      expect(data.items[0].quantity).toBe("20.0000");
      expect(data.items[0].unitPrice).toBe("4500.0000");
      expect(data.confidence.level).toBe("HIGH");
    });

    it("flags mismatched invoice (25 units & wrong unit price) as DISCREPANCY_FLAGGED, enforces override reason >= 10 chars, and overrides cleanly", async () => {
      // Upload mismatched invoice: 25 units (PO/GRN accepted = 20) @ 4800 (PO = 4500)
      const uploadRes = await invoicesPost(
        jsonReq(
          "http://localhost/api/v1/invoices",
          "POST",
          {
            purchaseOrderId: poId,
            supplierInvoiceNumber: "APEX-MISMATCH-001",
            invoiceDate: "2026-12-02",
            supplierGstin: alphaSup1Gstin,
            currency: "INR",
            items: [
              {
                poItemId,
                productId: alphaSteelProductId,
                description: "Industrial Steel Sheet 304 Grade",
                quantity: 25,
                unitPrice: 4800,
                taxRate: 18,
              },
            ],
          },
          authHeader(alphaFinanceToken)
        )
      );
      expect(uploadRes.status).toBe(201);
      mismatchedInvoiceId = (await uploadRes.json()).data.invoice.id;

      // Run 3-way match
      const matchRes = await invoiceMatchPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${mismatchedInvoiceId}/match`,
          "POST",
          undefined,
          authHeader(alphaFinanceToken)
        ),
        idCtx(mismatchedInvoiceId)
      );
      expect(matchRes.status).toBe(200);
      const matchBody = await matchRes.json();
      expect(matchBody.data.invoice.status).toBe("DISCREPANCY_FLAGGED");
      expect(matchBody.data.match.matchStatus).toBe("DISCREPANCY_FLAGGED");
      const discrepancyTypes = (
        matchBody.data.discrepancies as Array<{ type: string }>
      ).map((d) => d.type);
      expect(discrepancyTypes).toContain("QUANTITY_VARIANCE");
      expect(discrepancyTypes).toContain("PRICE_VARIANCE");

      // Approve without override fails with 422 THREE_WAY_MATCH_DISCREPANCY
      const approveNoOverrideRes = await invoiceApprovePost(
        jsonReq(
          `http://localhost/api/v1/invoices/${mismatchedInvoiceId}/approve`,
          "POST",
          {},
          authHeader(alphaFinanceToken)
        ),
        idCtx(mismatchedInvoiceId)
      );
      expect(approveNoOverrideRes.status).toBe(422);
      expect((await approveNoOverrideRes.json()).error.code).toBe(
        "THREE_WAY_MATCH_DISCREPANCY"
      );

      // Approve with short override reason (< 10 chars) also fails with 422
      const approveShortReasonRes = await invoiceApprovePost(
        jsonReq(
          `http://localhost/api/v1/invoices/${mismatchedInvoiceId}/approve`,
          "POST",
          {
            overrideException: true,
            exceptionReason: "short",
          },
          authHeader(alphaFinanceToken)
        ),
        idCtx(mismatchedInvoiceId)
      );
      expect(approveShortReasonRes.status).toBe(422);
      expect((await approveShortReasonRes.json()).error.code).toBe(
        "THREE_WAY_MATCH_DISCREPANCY"
      );

      // Approve with valid exception override succeeds & marks invoice_matches.matchStatus = OVERRIDDEN
      const approveOverrideRes = await invoiceApprovePost(
        jsonReq(
          `http://localhost/api/v1/invoices/${mismatchedInvoiceId}/approve`,
          "POST",
          {
            overrideException: true,
            exceptionReason: "CFO signed off alloy surcharge and overage settlement",
          },
          authHeader(alphaFinanceToken)
        ),
        idCtx(mismatchedInvoiceId)
      );
      expect(approveOverrideRes.status).toBe(200);
      const overrideBody = await approveOverrideRes.json();
      expect(overrideBody.data.exceptionOverridden).toBe(true);
      expect(overrideBody.data.match.matchStatus).toBe("OVERRIDDEN");
      expect(overrideBody.data.invoice.status).toBe("FINANCE_APPROVED");
      expect(overrideBody.data.invoice.paymentStatus).toBe("SCHEDULED");

      // Confirm persisted in invoice_matches table
      await withSystemDb(async (db) => {
        const [matchRow] = await db
          .select()
          .from(invoiceMatches)
          .where(eq(invoiceMatches.invoiceId, mismatchedInvoiceId));
        expect(matchRow.matchStatus).toBe("OVERRIDDEN");
        expect(matchRow.exceptionReason).toBe(
          "CFO signed off alloy surcharge and overage settlement"
        );
      });
    });

    it("rejects duplicate (supplierId, supplierInvoiceNumber) with 409 DUPLICATE_DOCUMENT and supports invoice rejection", async () => {
      const dupRes = await invoicesPost(
        jsonReq(
          "http://localhost/api/v1/invoices",
          "POST",
          {
            purchaseOrderId: poId,
            supplierInvoiceNumber: "APEX-MISMATCH-001",
            invoiceDate: "2026-12-02",
            supplierGstin: alphaSup1Gstin,
            items: [
              {
                poItemId,
                productId: alphaSteelProductId,
                description: "Industrial Steel Sheet 304 Grade",
                quantity: 20,
                unitPrice: 4500,
                taxRate: 18,
              },
            ],
          },
          authHeader(alphaFinanceToken)
        )
      );
      expect(dupRes.status).toBe(409);
      const dupBody = await dupRes.json();
      expect(dupBody.success).toBe(false);
      expect(dupBody.error.code).toBe("DUPLICATE_DOCUMENT");

      // Upload and reject a disputed invoice
      const badInvRes = await invoicesPost(
        jsonReq(
          "http://localhost/api/v1/invoices",
          "POST",
          {
            purchaseOrderId: poId,
            supplierInvoiceNumber: "APEX-REJECT-001",
            invoiceDate: "2026-12-03",
            supplierGstin: alphaSup1Gstin,
            items: [
              {
                poItemId,
                productId: alphaSteelProductId,
                description: "Industrial Steel Sheet 304 Grade",
                quantity: 30,
                unitPrice: 4500,
                taxRate: 18,
              },
            ],
          },
          authHeader(alphaFinanceToken)
        )
      );
      expect(badInvRes.status).toBe(201);
      const badInvId = (await badInvRes.json()).data.invoice.id as string;

      const rejectRes = await invoiceRejectPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${badInvId}/reject`,
          "POST",
          { reason: "Billed quantity exceeds PO and GRN quantities" },
          authHeader(alphaFinanceToken)
        ),
        idCtx(badInvId)
      );
      expect(rejectRes.status).toBe(200);
      expect((await rejectRes.json()).data.status).toBe("REJECTED");
    });

    it("processes a clean matching invoice end-to-end: MATCHED -> FINANCE_APPROVED (SCHEDULED) -> HANDED_OFF -> PAID with erpHandoffRef", async () => {
      const uploadRes = await invoicesPost(
        jsonReq(
          "http://localhost/api/v1/invoices",
          "POST",
          {
            purchaseOrderId: poId,
            supplierInvoiceNumber: "APEX-CLEAN-001",
            invoiceDate: "2026-12-04",
            supplierGstin: alphaSup1Gstin,
            currency: "INR",
            items: [
              {
                poItemId,
                productId: alphaSteelProductId,
                description: "Industrial Steel Sheet 304 Grade",
                quantity: 20,
                unitPrice: 4500,
                taxRate: 18,
              },
            ],
          },
          authHeader(alphaFinanceToken)
        )
      );
      expect(uploadRes.status).toBe(201);
      const uploadBody = await uploadRes.json();
      expect(uploadBody.data.invoice.totalAmount).toBe("106200.0000");
      cleanInvoiceId = uploadBody.data.invoice.id;

      // 3-Way Match -> MATCHED
      const matchRes = await invoiceMatchPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/match`,
          "POST",
          undefined,
          authHeader(alphaFinanceToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(matchRes.status).toBe(200);
      const matchBody = await matchRes.json();
      expect(matchBody.data.match.matchStatus).toBe("MATCHED");
      expect(matchBody.data.invoice.status).toBe("MATCHED");
      expect(matchBody.data.discrepancies).toEqual([]);

      // Finance Approve -> FINANCE_APPROVED, paymentStatus SCHEDULED
      const approveRes = await invoiceApprovePost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/approve`,
          "POST",
          { comments: "3-way match passed with zero variance" },
          authHeader(alphaFinanceToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(approveRes.status).toBe(200);
      const approveBody = await approveRes.json();
      expect(approveBody.data.exceptionOverridden).toBe(false);
      expect(approveBody.data.invoice.status).toBe("FINANCE_APPROVED");
      expect(approveBody.data.invoice.paymentStatus).toBe("SCHEDULED");

      // ERP Handoff (HANDOFF) -> status HANDED_OFF, paymentStatus HANDED_OFF, erpHandoffRef populated
      const handoffRes = await invoiceErpHandoffPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/erp-handoff`,
          "POST",
          { action: "HANDOFF", erpSystem: "SAP_S4HANA" },
          authHeader(alphaFinanceToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(handoffRes.status).toBe(200);
      const handoffBody = await handoffRes.json();
      expect(handoffBody.data.invoice.status).toBe("HANDED_OFF");
      expect(handoffBody.data.invoice.paymentStatus).toBe("HANDED_OFF");
      expect(handoffBody.data.invoice.erpHandoffRef).toMatch(/^ERP-\d{4}-[A-Z0-9]{8}$/);
      const ref: string = handoffBody.data.invoice.erpHandoffRef;

      // ERP Handoff (MARK_PAID) -> paymentStatus PAID with same erpHandoffRef
      const paidRes = await invoiceErpHandoffPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/erp-handoff`,
          "POST",
          { action: "MARK_PAID", paymentReference: "UTR-2026-887766" },
          authHeader(alphaFinanceToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(paidRes.status).toBe(200);
      const paidBody = await paidRes.json();
      expect(paidBody.data.invoice.status).toBe("HANDED_OFF");
      expect(paidBody.data.invoice.paymentStatus).toBe("PAID");
      expect(paidBody.data.invoice.erpHandoffRef).toBe(ref);
      expect(paidBody.data.erpPayload.paymentReference).toBe("UTR-2026-887766");
    });
  });

  describe("3. RBAC & Tenant Isolation (AlphaCorp vs BetaIndustries)", () => {
    it("blocks SUPPLIER and unauthorized roles from posting GRNs, transferring stock, or approving/handing-off invoices (403)", async () => {
      // SUPPLIER cannot post GRN
      const supPostGrnRes = await grnPostRoute(
        jsonReq(
          `http://localhost/api/v1/grns/${grnDraftForRbacId}/post`,
          "POST",
          undefined,
          authHeader(alphaSup1Token)
        ),
        idCtx(grnDraftForRbacId)
      );
      expect(supPostGrnRes.status).toBe(403);
      expect((await supPostGrnRes.json()).error.code).toBe("FORBIDDEN");

      // SUPPLIER cannot approve invoice
      const supApproveInvRes = await invoiceApprovePost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/approve`,
          "POST",
          {},
          authHeader(alphaSup1Token)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(supApproveInvRes.status).toBe(403);
      expect((await supApproveInvRes.json()).error.code).toBe("FORBIDDEN");

      // SUPPLIER cannot transfer stock or trigger ERP handoff
      const supTransferRes = await inventoryTransfersPost(
        jsonReq(
          "http://localhost/api/v1/inventory/transfers",
          "POST",
          {
            sourceWarehouseId: alphaWh1Id,
            destinationWarehouseId: alphaWh2Id,
            productId: alphaSteelProductId,
            quantity: 1,
          },
          authHeader(alphaSup1Token)
        )
      );
      expect(supTransferRes.status).toBe(403);

      const supHandoffRes = await invoiceErpHandoffPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/erp-handoff`,
          "POST",
          { action: "HANDOFF" },
          authHeader(alphaSup1Token)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(supHandoffRes.status).toBe(403);

      // PURCHASE_EXECUTIVE cannot post GRN; WAREHOUSE_MANAGER cannot approve invoice
      const buyerPostGrnRes = await grnPostRoute(
        jsonReq(
          `http://localhost/api/v1/grns/${grnDraftForRbacId}/post`,
          "POST",
          undefined,
          authHeader(alphaBuyerToken)
        ),
        idCtx(grnDraftForRbacId)
      );
      expect(buyerPostGrnRes.status).toBe(403);

      const whApproveInvRes = await invoiceApprovePost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/approve`,
          "POST",
          {},
          authHeader(alphaWarehouseToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(whApproveInvRes.status).toBe(403);
    });

    it("API level: BetaIndustries cannot list or access AlphaCorp GRNs, stock movements/balances, or invoices", async () => {
      // List endpoints return zero AlphaCorp records for BetaIndustries
      const betaGrnsRes = await grnsGet(
        jsonReq("http://localhost/api/v1/grns", "GET", undefined, authHeader(betaAdminToken))
      );
      expect(betaGrnsRes.status).toBe(200);
      expect((await betaGrnsRes.json()).data).toEqual([]);

      const betaBalRes = await inventoryBalancesGet(
        jsonReq(
          `http://localhost/api/v1/inventory/balances?productId=${alphaSteelProductId}`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        )
      );
      expect(betaBalRes.status).toBe(200);
      expect((await betaBalRes.json()).data.items).toEqual([]);

      const betaLedgerRes = await inventoryLedgerGet(
        jsonReq(
          "http://localhost/api/v1/inventory/ledger",
          "GET",
          undefined,
          authHeader(betaAdminToken)
        )
      );
      expect(betaLedgerRes.status).toBe(200);
      expect((await betaLedgerRes.json()).data).toEqual([]);

      const betaInvoicesRes = await invoicesGet(
        jsonReq("http://localhost/api/v1/invoices", "GET", undefined, authHeader(betaAdminToken))
      );
      expect(betaInvoicesRes.status).toBe(200);
      expect((await betaInvoicesRes.json()).data).toEqual([]);

      // Direct ID access & mutations against AlphaCorp resources return 404 (or 403)
      const crossGrnGet = await grnByIdGet(
        jsonReq(
          `http://localhost/api/v1/grns/${grn1Id}`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(grn1Id)
      );
      expect([403, 404]).toContain(crossGrnGet.status);
      expect(crossGrnGet.status).toBe(404);

      const crossGrnPost = await grnPostRoute(
        jsonReq(
          `http://localhost/api/v1/grns/${grnDraftForRbacId}/post`,
          "POST",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(grnDraftForRbacId)
      );
      expect(crossGrnPost.status).toBe(404);

      const crossInvGet = await invoiceByIdGet(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(crossInvGet.status).toBe(404);

      const crossInvMatch = await invoiceMatchPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/match`,
          "POST",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(crossInvMatch.status).toBe(404);

      const crossInvApprove = await invoiceApprovePost(
        jsonReq(
          `http://localhost/api/v1/invoices/${mismatchedInvoiceId}/approve`,
          "POST",
          {},
          authHeader(betaAdminToken)
        ),
        idCtx(mismatchedInvoiceId)
      );
      expect(crossInvApprove.status).toBe(404);

      const crossInvHandoff = await invoiceErpHandoffPost(
        jsonReq(
          `http://localhost/api/v1/invoices/${cleanInvoiceId}/erp-handoff`,
          "POST",
          { action: "HANDOFF" },
          authHeader(betaAdminToken)
        ),
        idCtx(cleanInvoiceId)
      );
      expect(crossInvHandoff.status).toBe(404);

      // Cross-tenant header override attempt with Beta buyer must be rejected with 403
      const crossHeaderRes = await grnsGet(
        jsonReq("http://localhost/api/v1/grns", "GET", undefined, {
          ...authHeader(betaBuyerToken),
          "x-tenant-id": alphaTenantId,
        })
      );
      expect(crossHeaderRes.status).toBe(403);
      expect((await crossHeaderRes.json()).error.code).toBe("FORBIDDEN_TENANT_ACCESS");
    });

    it("PostgreSQL RLS level: withTenantContext(BetaIndustries) returns 0 rows for all AlphaCorp Phase 3 tables", async () => {
      await withTenantContext({ tenantId: betaTenantId, role: "COMPANY_ADMIN" }, async (tx) => {
        expect(
          await tx.select().from(goodsReceipts).where(eq(goodsReceipts.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx
            .select()
            .from(goodsReceiptItems)
            .where(eq(goodsReceiptItems.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(stockMovements).where(eq(stockMovements.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(invoices).where(eq(invoices.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(invoiceItems).where(eq(invoiceItems.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(invoiceMatches).where(eq(invoiceMatches.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(poItems).where(eq(poItems.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(purchaseOrders).where(eq(purchaseOrders.tenantId, alphaTenantId))
        ).toHaveLength(0);
      });
    });
  });
});
