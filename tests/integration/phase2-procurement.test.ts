import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

process.env.PGLITE_DATA_DIR = "memory://";

import {
  ensureMigrated,
  resetDbSingletonForTests,
  withSystemDb,
  withTenantContext,
} from "@/server/db/client";
import { DEMO_PASSWORD, seedDatabase } from "@/server/db/seed";
import {
  budgets,
  departments,
  products,
  purchaseOrders,
  quotations,
  requisitions,
  rfqs,
  suppliers,
  tenants,
  warehouses,
} from "@/server/db/schema";
import { addMoney, dec } from "@/lib/decimal";
import { resetRateLimits } from "@/server/auth/rate-limit";

import { POST as loginPost } from "@/app/api/v1/auth/login/route";
import { GET as budgetsGet } from "@/app/api/v1/budgets/route";
import {
  GET as requisitionsGet,
  POST as requisitionsPost,
} from "@/app/api/v1/requisitions/route";
import {
  GET as requisitionByIdGet,
  PATCH as requisitionByIdPatch,
} from "@/app/api/v1/requisitions/[id]/route";
import { POST as requisitionSubmitPost } from "@/app/api/v1/requisitions/[id]/submit/route";
import { POST as requisitionResubmitPost } from "@/app/api/v1/requisitions/[id]/resubmit/route";
import { GET as approvalsInboxGet } from "@/app/api/v1/approvals/inbox/route";
import { POST as approvalStepDecidePost } from "@/app/api/v1/approvals/[stepId]/decide/route";
import { GET as approvalWorkflowsGet } from "@/app/api/v1/approvals/workflows/route";
import {
  GET as suppliersGet,
  POST as suppliersPost,
} from "@/app/api/v1/suppliers/route";
import { GET as supplierByIdGet } from "@/app/api/v1/suppliers/[id]/route";
import { POST as supplierVerifyPost } from "@/app/api/v1/suppliers/[id]/verify/route";
import { GET as rfqsGet, POST as rfqsPost } from "@/app/api/v1/rfqs/route";
import { GET as rfqByIdGet } from "@/app/api/v1/rfqs/[id]/route";
import { POST as rfqPublishPost } from "@/app/api/v1/rfqs/[id]/publish/route";
import {
  GET as rfqQuotationsGet,
  POST as rfqQuotationsPost,
} from "@/app/api/v1/rfqs/[id]/quotations/route";
import { GET as rfqComparisonGet } from "@/app/api/v1/rfqs/[id]/comparison/route";
import { POST as rfqAwardPost } from "@/app/api/v1/rfqs/[id]/award/route";
import { GET as quotationsGet } from "@/app/api/v1/quotations/route";
import { GET as purchaseOrdersGet } from "@/app/api/v1/purchase-orders/route";
import { GET as purchaseOrderByIdGet } from "@/app/api/v1/purchase-orders/[id]/route";
import { POST as purchaseOrderApprovePost } from "@/app/api/v1/purchase-orders/[id]/approve/route";
import { POST as purchaseOrderIssuePost } from "@/app/api/v1/purchase-orders/[id]/issue/route";
import { POST as purchaseOrderAcknowledgePost } from "@/app/api/v1/purchase-orders/[id]/acknowledge/route";
import { POST as purchaseOrderRevisePost } from "@/app/api/v1/purchase-orders/[id]/revise/route";
import { GET as purchaseOrderPdfGet } from "@/app/api/v1/purchase-orders/[id]/pdf/route";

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

async function loginAs(email: string, password = DEMO_PASSWORD) {
  const res = await loginPost(
    jsonReq("http://localhost/api/v1/auth/login", "POST", { email, password })
  );
  const payload = await res.json();
  expect(res.status).toBe(200);
  expect(payload.success).toBe(true);
  return payload.data.token as string;
}

describe("Phase 2: Core Procurement End-to-End Integration Suite", () => {
  let alphaTenantId = "";
  let betaTenantId = "";
  let alphaOpsDeptId = "";
  let alphaWh1Id = "";
  let alphaSteelProductId = "";
  let alphaBearingProductId = "";
  let alphaSup1Id = "";
  let alphaSup2Id = "";

  // User tokens
  let alphaBuyerToken = "";
  let alphaDeptMgrToken = "";
  let alphaProcMgrToken = "";
  let alphaFinanceToken = "";
  let alphaAdminToken = "";
  let alphaSup1Token = "";
  let alphaSup2Token = "";
  let betaAdminToken = "";
  let betaBuyerToken = "";
  let betaSupToken = "";

  // Shared lifecycle entities created across the E2E flow
  let approvedPrId = "";
  let steelReqItemId = "";
  let bearingReqItemId = "";
  let lastApprovalStepId = "";
  let registeredSupplierId = "";
  let rfqId = "";
  let quote1Id = "";
  let quote2Id = "";
  let po1Id = "";
  let po1Number = "";
  let po2Id = "";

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

      const [wh1] = await db
        .select()
        .from(warehouses)
        .where(and(eq(warehouses.tenantId, alphaTenantId), eq(warehouses.code, "WH-MUM-01")));
      alphaWh1Id = wh1.id;

      const alphaProducts = await db
        .select()
        .from(products)
        .where(eq(products.tenantId, alphaTenantId));
      alphaSteelProductId = alphaProducts.find((p) => p.sku === "ALP-STL-001")!.id;
      alphaBearingProductId = alphaProducts.find((p) => p.sku === "ALP-BRG-003")!.id;

      const alphaSuppliers = await db
        .select()
        .from(suppliers)
        .where(eq(suppliers.tenantId, alphaTenantId));
      alphaSup1Id = alphaSuppliers.find((s) => s.email === "supplier1@alphacorp.demo")!.id;
      alphaSup2Id = alphaSuppliers.find((s) => s.email === "supplier2@alphacorp.demo")!.id;
    });

    resetRateLimits();
    alphaBuyerToken = await loginAs("buyer@alphacorp.demo");
    alphaDeptMgrToken = await loginAs("deptmgr@alphacorp.demo");
    alphaProcMgrToken = await loginAs("procurement@alphacorp.demo");
    alphaFinanceToken = await loginAs("finance@alphacorp.demo");
    alphaAdminToken = await loginAs("admin@alphacorp.demo");
    alphaSup1Token = await loginAs("supplier1@alphacorp.demo");
    alphaSup2Token = await loginAs("supplier2@alphacorp.demo");
    betaAdminToken = await loginAs("admin@betaindustries.demo");
    betaBuyerToken = await loginAs("buyer@betaindustries.demo");
    betaSupToken = await loginAs("supplier@betaindustries.demo");
  });

  beforeEach(() => {
    resetRateLimits();
  });

  afterAll(async () => {
    await resetDbSingletonForTests();
  });

  describe("1. Budget & Requisition Lifecycle", () => {
    it("fails with 422 BUDGET_EXCEEDED when submitting a PR exceeding department budget", async () => {
      // OPS budget is 5,000,000.0000 INR. Create PR for 2,000 * 4,500 = 9,000,000.0000 INR
      const createRes = await requisitionsPost(
        jsonReq(
          "http://localhost/api/v1/requisitions",
          "POST",
          {
            title: "Over-Budget Steel Procurement",
            departmentId: alphaOpsDeptId,
            warehouseId: alphaWh1Id,
            justification: "Intentional over-budget test",
            requiredDeliveryDate: "2026-12-31",
            currency: "INR",
            items: [
              {
                productId: alphaSteelProductId,
                quantity: 2000,
                estimatedUnitPrice: 4500,
              },
            ],
          },
          authHeader(alphaBuyerToken)
        )
      );
      expect(createRes.status).toBe(201);
      const createBody = await createRes.json();
      expect(createBody.success).toBe(true);
      expect(createBody.data.status).toBe("DRAFT");
      expect(createBody.data.estimatedTotal).toBe("9000000.0000");

      const overBudgetPrId: string = createBody.data.id;

      const submitRes = await requisitionSubmitPost(
        jsonReq(
          `http://localhost/api/v1/requisitions/${overBudgetPrId}/submit`,
          "POST",
          undefined,
          authHeader(alphaBuyerToken)
        ),
        idCtx(overBudgetPrId)
      );
      expect(submitRes.status).toBe(422);
      const submitBody = await submitRes.json();
      expect(submitBody.success).toBe(false);
      expect(submitBody.error.code).toBe("BUDGET_EXCEEDED");

      // Verify OPS budget reservedAmount remains 0.0000
      const budgetsRes = await budgetsGet(
        jsonReq(
          `http://localhost/api/v1/budgets?departmentId=${alphaOpsDeptId}`,
          "GET",
          undefined,
          authHeader(alphaAdminToken)
        )
      );
      expect(budgetsRes.status).toBe(200);
      const budgetsBody = await budgetsRes.json();
      expect(budgetsBody.data[0].reservedAmount).toBe("0.0000");
    });

    it("creates a high-value multi-line PR (>200,000 INR), reserves budget, and triggers 3-tier approval steps", async () => {
      // Check seeded workflows first (requires approvals:read)
      const wfRes = await approvalWorkflowsGet(
        jsonReq(
          "http://localhost/api/v1/approvals/workflows",
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        )
      );
      expect(wfRes.status).toBe(200);
      const wfBody = await wfRes.json();
      expect(wfBody.data.length).toBeGreaterThanOrEqual(2);

      // Multi-line PR: 30 * 4500 (135,000) + 100 * 1200 (120,000) = 255,000.0000 INR
      const createRes = await requisitionsPost(
        jsonReq(
          "http://localhost/api/v1/requisitions",
          "POST",
          {
            title: "Q4 Plant Steel & Bearings Replenishment",
            departmentId: alphaOpsDeptId,
            warehouseId: alphaWh1Id,
            justification: "Production line preventive maintenance and raw sheet stock",
            requiredDeliveryDate: "2026-12-25",
            currency: "INR",
            items: [
              {
                productId: alphaSteelProductId,
                quantity: 30,
                estimatedUnitPrice: 4500,
              },
              {
                productId: alphaBearingProductId,
                quantity: 100,
                estimatedUnitPrice: 1200,
              },
            ],
          },
          authHeader(alphaBuyerToken)
        )
      );
      expect(createRes.status).toBe(201);
      const createBody = await createRes.json();
      expect(createBody.data.estimatedTotal).toBe("255000.0000");
      expect(createBody.data.items).toHaveLength(2);
      approvedPrId = createBody.data.id;

      const submitRes = await requisitionSubmitPost(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}/submit`,
          "POST",
          undefined,
          authHeader(alphaBuyerToken)
        ),
        idCtx(approvedPrId)
      );
      expect(submitRes.status).toBe(200);
      const submitBody = await submitRes.json();
      expect(submitBody.data.status).toBe("PENDING_APPROVAL");
      expect(submitBody.data.revisionNumber).toBe(1);
      expect(submitBody.data.budget.reservedAmount).toBe("255000.0000");
      expect(submitBody.data.budget.availableAmount).toBe("4745000.0000");

      const steps = submitBody.data.approvalSteps as Array<{
        id: string;
        stepOrder: number;
        requiredRoleKey: string;
        status: string;
      }>;
      expect(steps).toHaveLength(3);
      expect(steps.map((s) => [s.stepOrder, s.requiredRoleKey, s.status])).toEqual([
        [1, "DEPARTMENT_MANAGER", "PENDING"],
        [2, "PROCUREMENT_MANAGER", "PENDING"],
        [3, "FINANCE_EXECUTIVE", "PENDING"],
      ]);
    });

    it("handles REVISION_REQUESTED by Dept Mgr (releasing budget), buyer edit, and resubmit (revision 2 & re-reserved budget)", async () => {
      // Dept Mgr checks inbox and finds Step 1
      const inboxRes = await approvalsInboxGet(
        jsonReq(
          "http://localhost/api/v1/approvals/inbox",
          "GET",
          undefined,
          authHeader(alphaDeptMgrToken)
        )
      );
      expect(inboxRes.status).toBe(200);
      const inboxBody = await inboxRes.json();
      const step1 = (inboxBody.data as Array<{ stepId: string; entityId: string; stepOrder: number }>).find(
        (item) => item.entityId === approvedPrId && item.stepOrder === 1
      );
      expect(step1).toBeDefined();

      // Dept Mgr requests revision
      const revReqRes = await approvalStepDecidePost(
        jsonReq(
          `http://localhost/api/v1/approvals/${step1!.stepId}/decide`,
          "POST",
          {
            decision: "REVISION_REQUESTED",
            comments: "Increase ball bearing quantity from 100 to 120 boxes.",
          },
          authHeader(alphaDeptMgrToken)
        ),
        stepCtx(step1!.stepId)
      );
      expect(revReqRes.status).toBe(200);
      const revReqBody = await revReqRes.json();
      expect(revReqBody.data.entityStatus).toBe("REVISION_REQUESTED");

      // Verify budget was released back to 0.0000 reserved
      const budgetsRes = await budgetsGet(
        jsonReq(
          `http://localhost/api/v1/budgets?departmentId=${alphaOpsDeptId}`,
          "GET",
          undefined,
          authHeader(alphaAdminToken)
        )
      );
      expect(budgetsRes.status).toBe(200);
      const budgetsBody = await budgetsRes.json();
      expect(budgetsBody.data[0].reservedAmount).toBe("0.0000");
      expect(budgetsBody.data[0].availableAmount).toBe("5000000.0000");

      // Buyer edits the PR: bearings qty 120 -> 135,000 + 144,000 = 279,000.0000 INR
      const patchRes = await requisitionByIdPatch(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}`,
          "PATCH",
          {
            items: [
              {
                productId: alphaSteelProductId,
                quantity: 30,
                estimatedUnitPrice: 4500,
              },
              {
                productId: alphaBearingProductId,
                quantity: 120,
                estimatedUnitPrice: 1200,
              },
            ],
          },
          authHeader(alphaBuyerToken)
        ),
        idCtx(approvedPrId)
      );
      expect(patchRes.status).toBe(200);
      const patchBody = await patchRes.json();
      expect(patchBody.data.estimatedTotal).toBe("279000.0000");

      const items = patchBody.data.items as Array<{ id: string; productId: string }>;
      steelReqItemId = items.find((i) => i.productId === alphaSteelProductId)!.id;
      bearingReqItemId = items.find((i) => i.productId === alphaBearingProductId)!.id;

      // Buyer resubmits
      const resubmitRes = await requisitionResubmitPost(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}/resubmit`,
          "POST",
          undefined,
          authHeader(alphaBuyerToken)
        ),
        idCtx(approvedPrId)
      );
      expect(resubmitRes.status).toBe(200);
      const resubmitBody = await resubmitRes.json();
      expect(resubmitBody.data.status).toBe("PENDING_APPROVAL");
      expect(resubmitBody.data.revisionNumber).toBe(2);
      expect(resubmitBody.data.estimatedTotal).toBe("279000.0000");
      expect(resubmitBody.data.budget.reservedAmount).toBe("279000.0000");
      expect(resubmitBody.data.budget.availableAmount).toBe("4721000.0000");

      const activeSteps = (
        resubmitBody.data.approvalSteps as Array<{
          id: string;
          stepOrder: number;
          requiredRoleKey: string;
          status: string;
        }>
      ).filter((s) => s.status === "PENDING");
      expect(activeSteps).toHaveLength(3);
    });

    it("enforces role assignment on approval steps and approves Steps 1-3 sequentially to APPROVED", async () => {
      const prDetailRes = await requisitionByIdGet(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}`,
          "GET",
          undefined,
          authHeader(alphaBuyerToken)
        ),
        idCtx(approvedPrId)
      );
      expect(prDetailRes.status).toBe(200);
      const prDetailBody = await prDetailRes.json();

      const pendingSteps = (
        prDetailBody.data.approvalSteps as Array<{
          id: string;
          stepOrder: number;
          requiredRoleKey: string;
          status: string;
        }>
      )
        .filter((s) => s.status === "PENDING")
        .sort((a, b) => a.stepOrder - b.stepOrder);

      expect(pendingSteps).toHaveLength(3);
      const [step1, step2, step3] = pendingSteps;
      lastApprovalStepId = step3.id;

      // Non-assigned role (FINANCE_EXECUTIVE) cannot approve Step 1 (DEPARTMENT_MANAGER)
      const wrongRoleStep1Res = await approvalStepDecidePost(
        jsonReq(
          `http://localhost/api/v1/approvals/${step1.id}/decide`,
          "POST",
          { decision: "APPROVED" },
          authHeader(alphaFinanceToken)
        ),
        stepCtx(step1.id)
      );
      expect(wrongRoleStep1Res.status).toBe(403);
      const wrongRoleBody = await wrongRoleStep1Res.json();
      expect(wrongRoleBody.error.code).toBe("FORBIDDEN_RESOURCE_SCOPE");

      // Out-of-order approval of Step 2 before Step 1 is rejected with 422
      const outOfOrderRes = await approvalStepDecidePost(
        jsonReq(
          `http://localhost/api/v1/approvals/${step2.id}/decide`,
          "POST",
          { decision: "APPROVED" },
          authHeader(alphaProcMgrToken)
        ),
        stepCtx(step2.id)
      );
      expect(outOfOrderRes.status).toBe(422);
      const outOfOrderBody = await outOfOrderRes.json();
      expect(outOfOrderBody.error.code).toBe("INVALID_STATE_TRANSITION");

      // Step 1: DEPARTMENT_MANAGER approves
      const approve1Res = await approvalStepDecidePost(
        jsonReq(
          `http://localhost/api/v1/approvals/${step1.id}/decide`,
          "POST",
          { decision: "APPROVED", comments: "Department need verified" },
          authHeader(alphaDeptMgrToken)
        ),
        stepCtx(step1.id)
      );
      expect(approve1Res.status).toBe(200);
      expect((await approve1Res.json()).data.entityStatus).toBe("PENDING_APPROVAL");

      // Step 2: PROCUREMENT_MANAGER sees Step 2 in inbox and approves
      const procInboxRes = await approvalsInboxGet(
        jsonReq(
          "http://localhost/api/v1/approvals/inbox",
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        )
      );
      expect(procInboxRes.status).toBe(200);
      const procInbox = (await procInboxRes.json()).data as Array<{
        stepId: string;
        entityId: string;
      }>;
      expect(procInbox.some((i) => i.stepId === step2.id && i.entityId === approvedPrId)).toBe(
        true
      );

      const approve2Res = await approvalStepDecidePost(
        jsonReq(
          `http://localhost/api/v1/approvals/${step2.id}/decide`,
          "POST",
          { decision: "APPROVED", comments: "Approved for competitive RFQ sourcing" },
          authHeader(alphaProcMgrToken)
        ),
        stepCtx(step2.id)
      );
      expect(approve2Res.status).toBe(200);
      expect((await approve2Res.json()).data.entityStatus).toBe("PENDING_APPROVAL");

      // Step 3: FINANCE_EXECUTIVE sees Step 3 in inbox and approves
      const finInboxRes = await approvalsInboxGet(
        jsonReq(
          "http://localhost/api/v1/approvals/inbox",
          "GET",
          undefined,
          authHeader(alphaFinanceToken)
        )
      );
      expect(finInboxRes.status).toBe(200);
      const finInbox = (await finInboxRes.json()).data as Array<{
        stepId: string;
        entityId: string;
      }>;
      expect(finInbox.some((i) => i.stepId === step3.id && i.entityId === approvedPrId)).toBe(
        true
      );

      const approve3Res = await approvalStepDecidePost(
        jsonReq(
          `http://localhost/api/v1/approvals/${step3.id}/decide`,
          "POST",
          { decision: "APPROVED", comments: "Budget commitment approved" },
          authHeader(alphaFinanceToken)
        ),
        stepCtx(step3.id)
      );
      expect(approve3Res.status).toBe(200);
      expect((await approve3Res.json()).data.entityStatus).toBe("APPROVED");

      // Confirm PR status is now APPROVED
      const finalPrRes = await requisitionByIdGet(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}`,
          "GET",
          undefined,
          authHeader(alphaBuyerToken)
        ),
        idCtx(approvedPrId)
      );
      expect(finalPrRes.status).toBe(200);
      const finalPrBody = await finalPrRes.json();
      expect(finalPrBody.data.status).toBe("APPROVED");
      expect(finalPrBody.data.approvedAt).toBeTruthy();
    });
  });

  describe("2. Supplier & RFQ Lifecycle", () => {
    it("registers a PENDING supplier, blocks inviting unverified supplier to RFQ, then verifies supplier", async () => {
      // Register new supplier (starts as PENDING)
      const regRes = await suppliersPost(
        jsonReq(
          "http://localhost/api/v1/suppliers",
          "POST",
          {
            legalName: "Nova Precision Components Pvt Ltd",
            tradeName: "Nova Precision",
            gstin: "27AAACN1122K1Z4",
            pan: "AAACN1122K",
            email: "sales@novaprecision.demo",
            phone: "+91-9820055443",
            categories: ["RAW-MAT"],
            paymentTermsDays: 30,
          },
          authHeader(alphaBuyerToken)
        )
      );
      expect(regRes.status).toBe(201);
      const regBody = await regRes.json();
      expect(regBody.data.verificationStatus).toBe("PENDING");
      registeredSupplierId = regBody.data.id;

      // Attempting to create an RFQ inviting an unverified (PENDING) supplier must fail
      const unverifiedInviteRes = await rfqsPost(
        jsonReq(
          "http://localhost/api/v1/rfqs",
          "POST",
          {
            requisitionId: approvedPrId,
            title: "Should Fail With Unverified Supplier",
            submissionDeadline: "2026-12-20T18:00:00.000Z",
            supplierIds: [alphaSup1Id, registeredSupplierId],
          },
          authHeader(alphaBuyerToken)
        )
      );
      expect(unverifiedInviteRes.status).toBe(400);
      const unverifiedBody = await unverifiedInviteRes.json();
      expect(unverifiedBody.error.code).toBe("INVALID_STATE_TRANSITION");

      // PURCHASE_EXECUTIVE cannot verify supplier (requires suppliers:verify)
      const buyerVerifyRes = await supplierVerifyPost(
        jsonReq(
          `http://localhost/api/v1/suppliers/${registeredSupplierId}/verify`,
          "POST",
          { status: "VERIFIED", reason: "Unauthorized attempt" },
          authHeader(alphaBuyerToken)
        ),
        idCtx(registeredSupplierId)
      );
      expect(buyerVerifyRes.status).toBe(403);

      // PROCUREMENT_MANAGER verifies supplier -> VERIFIED
      const verifyRes = await supplierVerifyPost(
        jsonReq(
          `http://localhost/api/v1/suppliers/${registeredSupplierId}/verify`,
          "POST",
          { status: "VERIFIED", reason: "GSTIN & bank KYC verified" },
          authHeader(alphaProcMgrToken)
        ),
        idCtx(registeredSupplierId)
      );
      expect(verifyRes.status).toBe(200);
      const verifyBody = await verifyRes.json();
      expect(verifyBody.data.verificationStatus).toBe("VERIFIED");
    });

    it("creates and publishes RFQ for Supplier 1 & Supplier 2, isolates supplier quotations, and blocks supplier comparison", async () => {
      const createRfqRes = await rfqsPost(
        jsonReq(
          "http://localhost/api/v1/rfqs",
          "POST",
          {
            requisitionId: approvedPrId,
            title: "RFQ Steel Sheets & CNC Bearings Q4",
            notes: "Include freight and unloading charges in quotation",
            submissionDeadline: "2027-12-20T18:00:00.000Z",
            supplierIds: [alphaSup1Id, alphaSup2Id],
          },
          authHeader(alphaProcMgrToken)
        )
      );
      expect(createRfqRes.status).toBe(201);
      const createRfqBody = await createRfqRes.json();
      expect(createRfqBody.data.status).toBe("DRAFT");
      expect(createRfqBody.data.invitedSuppliers).toHaveLength(2);
      rfqId = createRfqBody.data.id;

      // Publish RFQ
      const publishRes = await rfqPublishPost(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/publish`,
          "POST",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(rfqId)
      );
      expect(publishRes.status).toBe(200);
      const publishBody = await publishRes.json();
      expect(publishBody.data.status).toBe("PUBLISHED");

      // Supplier 1 sees RFQ in list and detail
      const sup1ListRes = await rfqsGet(
        jsonReq("http://localhost/api/v1/rfqs", "GET", undefined, authHeader(alphaSup1Token))
      );
      expect(sup1ListRes.status).toBe(200);
      const sup1List = (await sup1ListRes.json()).data as Array<{ id: string }>;
      expect(sup1List.some((r) => r.id === rfqId)).toBe(true);

      // Supplier 1 submits Quotation 1 (higher landed cost: 344,840.0000)
      const q1Res = await rfqQuotationsPost(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/quotations`,
          "POST",
          {
            freightAmount: 3500,
            additionalCharges: 1500,
            deliveryLeadDays: 14,
            paymentTerms: "Net 30",
            warrantyMonths: 12,
            validUntil: "2027-12-31",
            notes: "Standard freight included",
            items: [
              {
                requisitionItemId: steelReqItemId,
                quantity: 30,
                unitPrice: 4600,
                taxRate: 18,
              },
              {
                requisitionItemId: bearingReqItemId,
                quantity: 120,
                unitPrice: 1250,
                taxRate: 18,
              },
            ],
          },
          authHeader(alphaSup1Token)
        ),
        idCtx(rfqId)
      );
      expect(q1Res.status).toBe(201);
      const q1Body = await q1Res.json();
      expect(q1Body.data.subtotalAmount).toBe("288000.0000");
      expect(q1Body.data.taxAmount).toBe("51840.0000");
      expect(q1Body.data.totalLandedCost).toBe("344840.0000");
      quote1Id = q1Body.data.id;

      // Supplier 2 submits Quotation 2 (lower landed cost: 306,940.0000, faster lead days: 7)
      const q2Res = await rfqQuotationsPost(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/quotations`,
          "POST",
          {
            freightAmount: 2000,
            additionalCharges: 500,
            deliveryLeadDays: 7,
            paymentTerms: "Net 45",
            warrantyMonths: 24,
            validUntil: "2027-12-31",
            notes: "Priority dispatch from Thane depot",
            items: [
              {
                requisitionItemId: steelReqItemId,
                quantity: 30,
                unitPrice: 4200,
                taxRate: 18,
              },
              {
                requisitionItemId: bearingReqItemId,
                quantity: 120,
                unitPrice: 1100,
                taxRate: 18,
              },
            ],
          },
          authHeader(alphaSup2Token)
        ),
        idCtx(rfqId)
      );
      expect(q2Res.status).toBe(201);
      const q2Body = await q2Res.json();
      expect(q2Body.data.subtotalAmount).toBe("258000.0000");
      expect(q2Body.data.taxAmount).toBe("46440.0000");
      expect(q2Body.data.totalLandedCost).toBe("306940.0000");
      quote2Id = q2Body.data.id;

      // Supplier 1 inspects GET /api/v1/rfqs/[id] -> must see ONLY Quote 1, never Quote 2
      const sup1RfqRes = await rfqByIdGet(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}`,
          "GET",
          undefined,
          authHeader(alphaSup1Token)
        ),
        idCtx(rfqId)
      );
      expect(sup1RfqRes.status).toBe(200);
      const sup1RfqBody = await sup1RfqRes.json();
      expect(sup1RfqBody.data.quotations).toHaveLength(1);
      expect(sup1RfqBody.data.quotations[0].id).toBe(quote1Id);
      expect(
        (sup1RfqBody.data.quotations as Array<{ id: string }>).some((q) => q.id === quote2Id)
      ).toBe(false);

      // Supplier 1 inspects GET /api/v1/rfqs/[id]/quotations -> must see ONLY Quote 1
      const sup1RfqQuotesRes = await rfqQuotationsGet(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/quotations`,
          "GET",
          undefined,
          authHeader(alphaSup1Token)
        ),
        idCtx(rfqId)
      );
      expect(sup1RfqQuotesRes.status).toBe(200);
      const sup1RfqQuotesBody = await sup1RfqQuotesRes.json();
      expect(sup1RfqQuotesBody.data).toHaveLength(1);
      expect(sup1RfqQuotesBody.data[0].id).toBe(quote1Id);

      // Supplier 1 inspects GET /api/v1/quotations -> must NOT see Supplier 2's Quote 2
      const sup1AllQuotesRes = await quotationsGet(
        jsonReq(
          "http://localhost/api/v1/quotations",
          "GET",
          undefined,
          authHeader(alphaSup1Token)
        )
      );
      expect(sup1AllQuotesRes.status).toBe(200);
      const sup1AllQuotesBody = await sup1AllQuotesRes.json();
      expect(
        (sup1AllQuotesBody.data as Array<{ id: string; supplierId: string }>).every(
          (q) => q.supplierId === alphaSup1Id
        )
      ).toBe(true);
      expect(
        (sup1AllQuotesBody.data as Array<{ id: string }>).some((q) => q.id === quote2Id)
      ).toBe(false);

      // Supplier 1 gets 403 on GET /api/v1/rfqs/[id]/comparison
      const sup1CompareRes = await rfqComparisonGet(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/comparison`,
          "GET",
          undefined,
          authHeader(alphaSup1Token)
        ),
        idCtx(rfqId)
      );
      expect(sup1CompareRes.status).toBe(403);
    });
  });

  describe("3. Vendor Comparison, Award, PO, Budget Commitment, Acknowledge, PDF & Revision", () => {
    it("computes deterministic landed cost and ranks quotations via GET /api/v1/rfqs/[id]/comparison", async () => {
      const compRes = await rfqComparisonGet(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/comparison`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(rfqId)
      );
      expect(compRes.status).toBe(200);
      const compBody = await compRes.json();
      const ranked = compBody.data.quotations as Array<{
        id: string;
        subtotalAmount: string;
        taxAmount: string;
        freightAmount: string;
        additionalCharges: string;
        totalLandedCost: string;
        rank: number;
        rankByLandedCost: number;
        isLowestLandedCost: boolean;
        comparisonScore: string;
      }>;

      expect(ranked).toHaveLength(2);

      // Deterministic totalLandedCost = subtotal + taxAmount + freight + additionalCharges
      for (const q of ranked) {
        const expectedTotal = addMoney(
          q.subtotalAmount,
          addMoney(q.taxAmount, addMoney(q.freightAmount, q.additionalCharges))
        );
        expect(q.totalLandedCost).toBe(expectedTotal);
      }

      // Quote 2 is lowest landed cost & rank 1
      expect(ranked[0].id).toBe(quote2Id);
      expect(ranked[0].rank).toBe(1);
      expect(ranked[0].rankByLandedCost).toBe(1);
      expect(ranked[0].isLowestLandedCost).toBe(true);
      expect(ranked[0].totalLandedCost).toBe("306940.0000");

      expect(ranked[1].id).toBe(quote1Id);
      expect(ranked[1].rank).toBe(2);
      expect(ranked[1].rankByLandedCost).toBe(2);
      expect(ranked[1].isLowestLandedCost).toBe(false);
      expect(ranked[1].totalLandedCost).toBe("344840.0000");

      expect(dec(ranked[0].comparisonScore).gt(dec(ranked[1].comparisonScore))).toBe(true);
      expect(compBody.data.recommendedLowestLandedCost.quotationId).toBe(quote2Id);
    });

    it("awards winning quotation, rejects competing quotation, updates PR to PO_ISSUED, and generates PO", async () => {
      // PURCHASE_EXECUTIVE cannot award (requires quotations:award)
      const buyerAwardRes = await rfqAwardPost(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/award`,
          "POST",
          { quotationId: quote2Id },
          authHeader(alphaBuyerToken)
        ),
        idCtx(rfqId)
      );
      expect(buyerAwardRes.status).toBe(403);

      // PROCUREMENT_MANAGER awards Quote 2
      const awardRes = await rfqAwardPost(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/award`,
          "POST",
          {
            quotationId: quote2Id,
            deliveryTerms: "CIF Mumbai Central Plant Warehouse",
            notes: "Awarded to lowest landed cost & fastest lead time vendor",
          },
          authHeader(alphaProcMgrToken)
        ),
        idCtx(rfqId)
      );
      expect(awardRes.status).toBe(201);
      const awardBody = await awardRes.json();

      expect(awardBody.data.awardedQuotation.id).toBe(quote2Id);
      expect(awardBody.data.awardedQuotation.status).toBe("AWARDED");
      expect(awardBody.data.rfq.status).toBe("AWARDED");
      expect(awardBody.data.rfq.awardedQuotationId).toBe(quote2Id);

      const po = awardBody.data.purchaseOrder;
      expect(po.status).toBe("PENDING_APPROVAL");
      expect(po.revisionNumber).toBe(1);
      expect(po.supplierId).toBe(alphaSup2Id);
      expect(po.totalAmount).toBe("306940.0000");
      expect(awardBody.data.poItems).toHaveLength(2);
      po1Id = po.id;
      po1Number = po.poNumber;

      // Verify losing Quotation 1 is REJECTED
      const quotesRes = await rfqQuotationsGet(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/quotations`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(rfqId)
      );
      expect(quotesRes.status).toBe(200);
      const quotesList = (await quotesRes.json()).data as Array<{ id: string; status: string }>;
      expect(quotesList.find((q) => q.id === quote1Id)?.status).toBe("REJECTED");
      expect(quotesList.find((q) => q.id === quote2Id)?.status).toBe("AWARDED");

      // Verify PR status transitioned to PO_ISSUED
      const prRes = await requisitionByIdGet(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(approvedPrId)
      );
      expect(prRes.status).toBe(200);
      expect((await prRes.json()).data.status).toBe("PO_ISSUED");
    });

    it("approves PO, issues PO (moving budget reserved -> spent), and allows winning supplier only to acknowledge", async () => {
      // PURCHASE_EXECUTIVE cannot approve PO
      const buyerApproveRes = await purchaseOrderApprovePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/approve`,
          "POST",
          {},
          authHeader(alphaBuyerToken)
        ),
        idCtx(po1Id)
      );
      expect(buyerApproveRes.status).toBe(403);

      // PROCUREMENT_MANAGER approves PO
      const approveRes = await purchaseOrderApprovePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/approve`,
          "POST",
          { comments: "Commercial terms verified" },
          authHeader(alphaProcMgrToken)
        ),
        idCtx(po1Id)
      );
      expect(approveRes.status).toBe(200);
      expect((await approveRes.json()).data.status).toBe("APPROVED");

      // Issue PO -> moves budget reservedAmount (279,000) to spentAmount (306,940)
      const issueRes = await purchaseOrderIssuePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/issue`,
          "POST",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(po1Id)
      );
      expect(issueRes.status).toBe(200);
      const issueBody = await issueRes.json();
      expect(issueBody.data.status).toBe("ISSUED");
      expect(issueBody.data.issuedAt).toBeTruthy();

      // Verify budget reservedAmount -> spentAmount
      const budgetsRes = await budgetsGet(
        jsonReq(
          `http://localhost/api/v1/budgets?departmentId=${alphaOpsDeptId}`,
          "GET",
          undefined,
          authHeader(alphaAdminToken)
        )
      );
      expect(budgetsRes.status).toBe(200);
      const opsBudget = (await budgetsRes.json()).data[0];
      expect(opsBudget.reservedAmount).toBe("0.0000");
      expect(opsBudget.spentAmount).toBe("306940.0000");

      // Internal team (PROCUREMENT_MANAGER / PURCHASE_EXECUTIVE) must NOT acknowledge on behalf of supplier
      const procMgrAckRes = await purchaseOrderAcknowledgePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/acknowledge`,
          "POST",
          { notes: "Internal override attempt" },
          authHeader(alphaProcMgrToken)
        ),
        idCtx(po1Id)
      );
      expect(procMgrAckRes.status).toBe(403);

      const buyerAckRes = await purchaseOrderAcknowledgePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/acknowledge`,
          "POST",
          { notes: "Internal override attempt" },
          authHeader(alphaBuyerToken)
        ),
        idCtx(po1Id)
      );
      expect(buyerAckRes.status).toBe(403);

      // Losing Supplier 1 must NOT see awardedQuotationId or internal PR estimated budget
      const sup1RfqListRes = await rfqsGet(
        jsonReq("http://localhost/api/v1/rfqs", "GET", undefined, authHeader(alphaSup1Token))
      );
      expect(sup1RfqListRes.status).toBe(200);
      const sup1RfqRow = (await sup1RfqListRes.json()).data.find((r: { id: string }) => r.id === rfqId);
      expect(sup1RfqRow).toBeTruthy();
      expect(sup1RfqRow.awardedQuotationId).toBeNull();
      expect(sup1RfqRow.awardOutcome).toBe("AWARDED_TO_ANOTHER_VENDOR");

      const sup1RfqDetailRes = await rfqByIdGet(
        jsonReq(`http://localhost/api/v1/rfqs/${rfqId}`, "GET", undefined, authHeader(alphaSup1Token)),
        idCtx(rfqId)
      );
      expect(sup1RfqDetailRes.status).toBe(200);
      const sup1RfqDetail = (await sup1RfqDetailRes.json()).data;
      expect(sup1RfqDetail.awardedQuotationId).toBeNull();
      expect(sup1RfqDetail.requisition?.estimatedTotal).toBeNull();
      expect(sup1RfqDetail.quotations).toHaveLength(1);
      expect(sup1RfqDetail.invitedSuppliers).toHaveLength(1);

      // Non-winning Supplier 1 cannot acknowledge PO (RLS hides non-owned PO -> 404 or guard -> 403)
      const sup1AckRes = await purchaseOrderAcknowledgePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/acknowledge`,
          "POST",
          { notes: "Unauthorized supplier ack" },
          authHeader(alphaSup1Token)
        ),
        idCtx(po1Id)
      );
      expect([403, 404]).toContain(sup1AckRes.status);
      const sup1AckBody = await sup1AckRes.json();
      expect(sup1AckBody.success).toBe(false);

      // Winning Supplier 2 acknowledges PO -> ACKNOWLEDGED
      const sup2AckRes = await purchaseOrderAcknowledgePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/acknowledge`,
          "POST",
          { notes: "Confirmed dispatch schedule" },
          authHeader(alphaSup2Token)
        ),
        idCtx(po1Id)
      );
      expect(sup2AckRes.status).toBe(200);
      expect((await sup2AckRes.json()).data.status).toBe("ACKNOWLEDGED");
    });

    it("generates a valid PDF for the Purchase Order and creates revision 2 preserving revision 1", async () => {
      // Non-winning Supplier 1 cannot download PO PDF (RLS hides non-owned PO -> 404 or guard -> 403)
      const sup1PdfRes = await purchaseOrderPdfGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/pdf`,
          "GET",
          undefined,
          authHeader(alphaSup1Token)
        ),
        idCtx(po1Id)
      );
      expect([403, 404]).toContain(sup1PdfRes.status);
      expect(sup1PdfRes.headers.get("content-type")).not.toBe("application/pdf");

      // Procurement Manager / Winning Supplier downloads PDF -> 200 application/pdf starting with %PDF-
      const pdfRes = await purchaseOrderPdfGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/pdf`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(po1Id)
      );
      expect(pdfRes.status).toBe(200);
      expect(pdfRes.headers.get("content-type")).toBe("application/pdf");
      const pdfBytes = Buffer.from(await pdfRes.arrayBuffer());
      expect(pdfBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");
      expect(pdfBytes.length).toBeGreaterThan(500);

      // Revise PO -> creates revision 2 preserving revision 1
      const reviseRes = await purchaseOrderRevisePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/revise`,
          "POST",
          {
            freightAmount: 2500,
            deliveryTerms: "Express Freight CIF Mumbai Warehouse",
            reason: "Expedited delivery requested by operations",
          },
          authHeader(alphaProcMgrToken)
        ),
        idCtx(po1Id)
      );
      expect(reviseRes.status).toBe(201);
      const reviseBody = await reviseRes.json();
      expect(reviseBody.data.purchaseOrder.poNumber).toBe(po1Number);
      expect(reviseBody.data.purchaseOrder.revisionNumber).toBe(2);
      expect(reviseBody.data.purchaseOrder.parentPoId).toBe(po1Id);
      expect(reviseBody.data.purchaseOrder.totalAmount).toBe("307440.0000");
      expect(reviseBody.data.purchaseOrder.status).toBe("PENDING_APPROVAL");
      expect(reviseBody.data.items).toHaveLength(2);
      po2Id = reviseBody.data.purchaseOrder.id;

      // Verify revision 1 is preserved intact and revisions array shows both 1 & 2
      const po1DetailRes = await purchaseOrderByIdGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}`,
          "GET",
          undefined,
          authHeader(alphaProcMgrToken)
        ),
        idCtx(po1Id)
      );
      expect(po1DetailRes.status).toBe(200);
      const po1DetailBody = await po1DetailRes.json();
      expect(po1DetailBody.data.revisionNumber).toBe(1);
      expect(po1DetailBody.data.status).toBe("ACKNOWLEDGED");
      expect(po1DetailBody.data.totalAmount).toBe("306940.0000");
      expect(po1DetailBody.data.revisions).toHaveLength(2);
      expect(
        (po1DetailBody.data.revisions as Array<{ id: string; revisionNumber: number }>).map(
          (r) => [r.id, r.revisionNumber]
        )
      ).toEqual([
        [po1Id, 1],
        [po2Id, 2],
      ]);
    });
  });

  describe("4. Tenant Isolation on Phase 2 Entities (AlphaCorp vs BetaIndustries)", () => {
    it("API level: BetaIndustries users see empty lists and receive 404/403 on all AlphaCorp Phase 2 entities", async () => {
      // List endpoints return zero AlphaCorp records for BetaIndustries
      const betaPrListRes = await requisitionsGet(
        jsonReq("http://localhost/api/v1/requisitions", "GET", undefined, authHeader(betaAdminToken))
      );
      expect(betaPrListRes.status).toBe(200);
      expect((await betaPrListRes.json()).data).toEqual([]);

      const betaInboxRes = await approvalsInboxGet(
        jsonReq(
          "http://localhost/api/v1/approvals/inbox",
          "GET",
          undefined,
          authHeader(betaAdminToken)
        )
      );
      expect(betaInboxRes.status).toBe(200);
      expect((await betaInboxRes.json()).data).toEqual([]);

      const betaSuppliersRes = await suppliersGet(
        jsonReq("http://localhost/api/v1/suppliers", "GET", undefined, authHeader(betaAdminToken))
      );
      expect(betaSuppliersRes.status).toBe(200);
      const betaSups = (await betaSuppliersRes.json()).data as Array<{
        id: string;
        tenantId: string;
      }>;
      expect(betaSups.every((s) => s.tenantId === betaTenantId)).toBe(true);
      expect(betaSups.some((s) => s.id === alphaSup1Id || s.id === registeredSupplierId)).toBe(
        false
      );

      const betaRfqsRes = await rfqsGet(
        jsonReq("http://localhost/api/v1/rfqs", "GET", undefined, authHeader(betaAdminToken))
      );
      expect(betaRfqsRes.status).toBe(200);
      expect((await betaRfqsRes.json()).data).toEqual([]);

      const betaQuotesRes = await quotationsGet(
        jsonReq("http://localhost/api/v1/quotations", "GET", undefined, authHeader(betaAdminToken))
      );
      expect(betaQuotesRes.status).toBe(200);
      expect((await betaQuotesRes.json()).data).toEqual([]);

      const betaPosRes = await purchaseOrdersGet(
        jsonReq(
          "http://localhost/api/v1/purchase-orders",
          "GET",
          undefined,
          authHeader(betaAdminToken)
        )
      );
      expect(betaPosRes.status).toBe(200);
      expect((await betaPosRes.json()).data).toEqual([]);

      // Direct ID access & mutations against AlphaCorp resources must return 404 (or 403)
      const crossPrGet = await requisitionByIdGet(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}`,
          "GET",
          undefined,
          authHeader(betaBuyerToken)
        ),
        idCtx(approvedPrId)
      );
      expect(crossPrGet.status).toBe(404);

      const crossPrSubmit = await requisitionSubmitPost(
        jsonReq(
          `http://localhost/api/v1/requisitions/${approvedPrId}/submit`,
          "POST",
          undefined,
          authHeader(betaBuyerToken)
        ),
        idCtx(approvedPrId)
      );
      expect(crossPrSubmit.status).toBe(404);

      const crossStepDecide = await approvalStepDecidePost(
        jsonReq(
          `http://localhost/api/v1/approvals/${lastApprovalStepId}/decide`,
          "POST",
          { decision: "APPROVED" },
          authHeader(betaAdminToken)
        ),
        stepCtx(lastApprovalStepId)
      );
      expect(crossStepDecide.status).toBe(404);

      const crossSupplierGet = await supplierByIdGet(
        jsonReq(
          `http://localhost/api/v1/suppliers/${alphaSup1Id}`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(alphaSup1Id)
      );
      expect(crossSupplierGet.status).toBe(404);

      const crossSupplierVerify = await supplierVerifyPost(
        jsonReq(
          `http://localhost/api/v1/suppliers/${registeredSupplierId}/verify`,
          "POST",
          { status: "SUSPENDED" },
          authHeader(betaAdminToken)
        ),
        idCtx(registeredSupplierId)
      );
      expect(crossSupplierVerify.status).toBe(404);

      const crossRfqGet = await rfqByIdGet(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(rfqId)
      );
      expect(crossRfqGet.status).toBe(404);

      const crossRfqComp = await rfqComparisonGet(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/comparison`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(rfqId)
      );
      expect(crossRfqComp.status).toBe(404);

      const crossRfqAward = await rfqAwardPost(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/award`,
          "POST",
          { quotationId: quote2Id },
          authHeader(betaAdminToken)
        ),
        idCtx(rfqId)
      );
      expect(crossRfqAward.status).toBe(404);

      const crossSupRfqQuote = await rfqQuotationsPost(
        jsonReq(
          `http://localhost/api/v1/rfqs/${rfqId}/quotations`,
          "POST",
          {
            deliveryLeadDays: 5,
            paymentTerms: "Net 30",
            validUntil: "2027-12-31",
            items: [{ requisitionItemId: steelReqItemId, unitPrice: 1000 }],
          },
          authHeader(betaSupToken)
        ),
        idCtx(rfqId)
      );
      expect([403, 404]).toContain(crossSupRfqQuote.status);

      const crossPoGet = await purchaseOrderByIdGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(po1Id)
      );
      expect(crossPoGet.status).toBe(404);

      const crossPoApprove = await purchaseOrderApprovePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po2Id}/approve`,
          "POST",
          {},
          authHeader(betaAdminToken)
        ),
        idCtx(po2Id)
      );
      expect(crossPoApprove.status).toBe(404);

      const crossPoIssue = await purchaseOrderIssuePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po2Id}/issue`,
          "POST",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(po2Id)
      );
      expect(crossPoIssue.status).toBe(404);

      const crossPoAck = await purchaseOrderAcknowledgePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/acknowledge`,
          "POST",
          {},
          authHeader(betaSupToken)
        ),
        idCtx(po1Id)
      );
      expect(crossPoAck.status).toBe(404);

      const crossPoRevise = await purchaseOrderRevisePost(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/revise`,
          "POST",
          { reason: "Cross-tenant tamper" },
          authHeader(betaAdminToken)
        ),
        idCtx(po1Id)
      );
      expect(crossPoRevise.status).toBe(404);

      const crossPoPdf = await purchaseOrderPdfGet(
        jsonReq(
          `http://localhost/api/v1/purchase-orders/${po1Id}/pdf`,
          "GET",
          undefined,
          authHeader(betaAdminToken)
        ),
        idCtx(po1Id)
      );
      expect(crossPoPdf.status).toBe(404);
    });

    it("PostgreSQL RLS level: withTenantContext(BetaIndustries) hides all AlphaCorp Phase 2 records", async () => {
      await withTenantContext({ tenantId: betaTenantId, role: "COMPANY_ADMIN" }, async (tx) => {
        expect(
          await tx.select().from(requisitions).where(eq(requisitions.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(rfqs).where(eq(rfqs.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(quotations).where(eq(quotations.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(suppliers).where(eq(suppliers.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx
            .select()
            .from(purchaseOrders)
            .where(eq(purchaseOrders.tenantId, alphaTenantId))
        ).toHaveLength(0);
        expect(
          await tx.select().from(budgets).where(eq(budgets.tenantId, alphaTenantId))
        ).toHaveLength(0);
      });
    });
  });
});
