import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

process.env.PGLITE_DATA_DIR = "memory://";

import {
  ensureMigrated,
  resetDbSingletonForTests,
  withSystemDb,
} from "@/server/db/client";
import { DEMO_PASSWORD, seedDatabase } from "@/server/db/seed";
import { products, tenants, warehouses } from "@/server/db/schema";
import { resetRateLimits } from "@/server/auth/rate-limit";

import { POST as loginPost } from "@/app/api/v1/auth/login/route";
import { GET as dashboardGet } from "@/app/api/v1/dashboard/route";
import { GET as departmentsGet } from "@/app/api/v1/departments/route";
import { POST as requisitionsPost } from "@/app/api/v1/requisitions/route";
import { POST as requisitionSubmitPost } from "@/app/api/v1/requisitions/[id]/submit/route";
import { GET as approvalsInboxGet } from "@/app/api/v1/approvals/inbox/route";
import { POST as approvalDecidePost } from "@/app/api/v1/approvals/[stepId]/decide/route";
import { GET as suppliersGet } from "@/app/api/v1/suppliers/route";
import { POST as rfqsPost } from "@/app/api/v1/rfqs/route";
import { POST as rfqPublishPost } from "@/app/api/v1/rfqs/[id]/publish/route";
import { GET as rfqByIdGet } from "@/app/api/v1/rfqs/[id]/route";

function reqWithAuth(url: string, method: string, token: string, body?: unknown): Request {
  return new Request(url, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

async function login(email: string): Promise<string> {
  const res = await loginPost(
    new Request("http://localhost/api/v1/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password: DEMO_PASSWORD }),
    })
  );
  const payload = await res.json();
  expect(res.status).toBe(200);
  return payload.data.token as string;
}

describe("Role-Personalized Dashboard & Fast RFQ Detail", () => {
  let adminToken = "";
  let buyerToken = "";
  let deptMgrToken = "";
  let supplier1Token = "";
  let betaAdminToken = "";
  let rfqId = "";

  beforeAll(async () => {
    await resetDbSingletonForTests();
    await ensureMigrated();
    await seedDatabase();
    resetRateLimits();

    adminToken = await login("admin@alphacorp.demo");
    buyerToken = await login("buyer@alphacorp.demo");
    deptMgrToken = await login("deptmgr@alphacorp.demo");
    supplier1Token = await login("supplier1@alphacorp.demo");
    betaAdminToken = await login("admin@betaindustries.demo");

    let alphaDeptId = "";
    let alphaWhId = "";
    let laptopId = "";
    await withSystemDb(async (db) => {
      const [alpha] = await db.select().from(tenants).where(eq(tenants.slug, "alphacorp"));
      const [wh] = await db
        .select()
        .from(warehouses)
        .where(and(eq(warehouses.tenantId, alpha.id), eq(warehouses.code, "WH-MUM-01")));
      alphaWhId = wh.id;
      const [laptop] = await db
        .select()
        .from(products)
        .where(and(eq(products.tenantId, alpha.id), eq(products.sku, "ALP-LAP-002")));
      laptopId = laptop.id;
    });

    const deptRes = await departmentsGet(
      reqWithAuth("http://localhost/api/v1/departments", "GET", buyerToken)
    );
    const depts = (await deptRes.json()).data as Array<{ id: string; code: string }>;
    alphaDeptId = depts.find((d) => d.code === "OPS")!.id;

    // Create PR -> Submit -> Approve -> Create & Publish RFQ for Supplier 1
    const prRes = await requisitionsPost(
      reqWithAuth("http://localhost/api/v1/requisitions", "POST", buyerToken, {
        title: "Workstations for Engineering",
        departmentId: alphaDeptId,
        warehouseId: alphaWhId,
        requiredDeliveryDate: "2026-12-20",
        items: [
          {
            productId: laptopId,
            quantity: "2",
            unit: "UNIT",
            estimatedUnitPrice: "72000",
          },
        ],
      })
    );
    const prId = (await prRes.json()).data.id as string;

    await requisitionSubmitPost(
      reqWithAuth(`http://localhost/api/v1/requisitions/${prId}/submit`, "POST", buyerToken, {}),
      { params: Promise.resolve({ id: prId }) }
    );

    const inboxRes = await approvalsInboxGet(
      reqWithAuth("http://localhost/api/v1/approvals/inbox", "GET", deptMgrToken)
    );
    const step = (await inboxRes.json()).data[0] as { stepId: string };
    const decideRes = await approvalDecidePost(
      reqWithAuth(`http://localhost/api/v1/approvals/${step.stepId}/decide`, "POST", deptMgrToken, {
        decision: "APPROVED",
        comments: "Approved for sourcing",
      }),
      { params: Promise.resolve({ stepId: step.stepId }) }
    );
    expect(decideRes.status).toBe(200);

    const supRes = await suppliersGet(
      reqWithAuth("http://localhost/api/v1/suppliers", "GET", buyerToken)
    );
    const sup1 = ((await supRes.json()).data as Array<{ id: string; supplierCode: string }>).find(
      (s) => s.supplierCode === "SUP-ALP-001"
    )!;

    const rfqRes = await rfqsPost(
      reqWithAuth("http://localhost/api/v1/rfqs", "POST", buyerToken, {
        requisitionId: prId,
        title: "RFQ Workstations",
        submissionDeadline: "2026-12-25T12:00:00.000Z",
        supplierIds: [sup1.id],
      })
    );
    rfqId = (await rfqRes.json()).data.id as string;

    await rfqPublishPost(
      reqWithAuth(`http://localhost/api/v1/rfqs/${rfqId}/publish`, "POST", buyerToken, {}),
      { params: Promise.resolve({ id: rfqId }) }
    );
  });

  afterAll(async () => {
    await resetDbSingletonForTests();
  });

  it("returns supplier-scoped analytics and open RFQs for SUPPLIER without internal company data", async () => {
    const res = await dashboardGet(
      reqWithAuth("http://localhost/api/v1/dashboard", "GET", supplier1Token)
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;

    expect(body.mode).toBe("SUPPLIER");
    expect(body.supplier.supplierCode).toBe("SUP-ALP-001");
    expect(body.metrics.openRfqsCount).toBe(1);
    expect(body.openRfqs).toHaveLength(1);
    expect(body.openRfqs[0].id).toBe(rfqId);
    // Internal company fields must NOT be exposed to Supplier
    expect(body.budgets).toBeUndefined();
    expect(body.departments).toBeUndefined();
    expect(body.auditLogs).toBeUndefined();
  });

  it("returns PURCHASE_EXECUTIVE assigned tasks cleanly", async () => {
    const res = await dashboardGet(
      reqWithAuth("http://localhost/api/v1/dashboard", "GET", buyerToken)
    );
    expect(res.status).toBe(200);
    const body = (await res.json()).data;

    expect(body.mode).toBe("PURCHASE_EXECUTIVE");
    expect(body.pipeline.activeRfqs).toBe(1);
    expect(Array.isArray(body.tasks)).toBe(true);
  });

  it("returns full OPERATIONS overview for COMPANY_ADMIN and isolates BetaIndustries", async () => {
    const [alphaRes, betaRes] = await Promise.all([
      dashboardGet(reqWithAuth("http://localhost/api/v1/dashboard", "GET", adminToken)),
      dashboardGet(reqWithAuth("http://localhost/api/v1/dashboard", "GET", betaAdminToken)),
    ]);

    expect(alphaRes.status).toBe(200);
    expect(betaRes.status).toBe(200);

    const alphaData = (await alphaRes.json()).data;
    const betaData = (await betaRes.json()).data;

    expect(alphaData.mode).toBe("OPERATIONS");
    expect(alphaData.pipeline.activeRfqs).toBe(1);
    expect(alphaData.budgets.length).toBeGreaterThan(0);

    expect(betaData.mode).toBe("OPERATIONS");
    expect(betaData.pipeline.activeRfqs).toBe(0);
    expect(betaData.pipeline.totalPrs).toBe(0);
  });

  it("prevents SUPPLIER from seeing any competitor supplier in /api/v1/suppliers", async () => {
    const supplier2Token = await login("supplier2@alphacorp.demo");

    const sup2ListRes = await suppliersGet(
      reqWithAuth("http://localhost/api/v1/suppliers", "GET", supplier2Token)
    );
    expect(sup2ListRes.status).toBe(200);
    const sup2List = (await sup2ListRes.json()).data as Array<{
      id: string;
      supplierCode: string;
      legalName: string;
    }>;
    expect(sup2List).toHaveLength(1);
    expect(sup2List[0].supplierCode).toBe("SUP-ALP-002");
    expect(sup2List.some((s) => s.supplierCode === "SUP-ALP-001")).toBe(false);
  });

  it("loads RFQ details cleanly under concurrent PGlite requests without 500 errors", async () => {
    const responses = await Promise.all([
      rfqByIdGet(reqWithAuth(`http://localhost/api/v1/rfqs/${rfqId}`, "GET", adminToken), {
        params: Promise.resolve({ id: rfqId }),
      }),
      rfqByIdGet(reqWithAuth(`http://localhost/api/v1/rfqs/${rfqId}`, "GET", buyerToken), {
        params: Promise.resolve({ id: rfqId }),
      }),
      rfqByIdGet(reqWithAuth(`http://localhost/api/v1/rfqs/${rfqId}`, "GET", supplier1Token), {
        params: Promise.resolve({ id: rfqId }),
      }),
    ]);

    for (const res of responses) {
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.data.id).toBe(rfqId);
    }
  });
});
