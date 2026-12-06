import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";

process.env.PGLITE_DATA_DIR = "memory://";

import {
  ensureMigrated,
  resetDbSingletonForTests,
  withSystemDb,
  withTenantContext,
} from "@/server/db/client";
import { seedDatabase, DEMO_PASSWORD } from "@/server/db/seed";
import {
  auditLogs,
  budgets,
  departments,
  memberships,
  tenants,
  users,
  warehouses,
} from "@/server/db/schema";
import { ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { ROLE_PERMISSION_MATRIX } from "@/lib/contracts/rbac";
import { hashToken } from "@/server/auth/password";
import { resetRateLimits } from "@/server/auth/rate-limit";

import { GET as healthGet } from "@/app/api/v1/health/route";
import { POST as loginPost } from "@/app/api/v1/auth/login/route";
import { GET as meGet } from "@/app/api/v1/auth/me/route";
import { POST as registerPost } from "@/app/api/v1/auth/register/route";
import { POST as acceptInvitePost } from "@/app/api/v1/auth/accept-invite/route";
import { POST as forgotPasswordPost } from "@/app/api/v1/auth/forgot-password/route";
import { POST as resetPasswordPost } from "@/app/api/v1/auth/reset-password/route";
import {
  GET as platformTenantsGet,
  POST as platformTenantsPost,
} from "@/app/api/v1/platform/tenants/route";
import {
  GET as companySettingsGet,
  PATCH as companySettingsPatch,
} from "@/app/api/v1/settings/company/route";
import { POST as usersInvitePost } from "@/app/api/v1/users/invite/route";
import { GET as usersGet } from "@/app/api/v1/users/route";
import { GET as departmentsGet } from "@/app/api/v1/departments/route";
import { GET as budgetsGet } from "@/app/api/v1/budgets/route";
import { GET as auditLogsGet } from "@/app/api/v1/audit-logs/route";

function jsonReq(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Request {
  const init: RequestInit = {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  return new Request(url, init);
}

async function loginAs(email: string, password = DEMO_PASSWORD, tenantSlug?: string) {
  const res = await loginPost(
    jsonReq("http://localhost/api/v1/auth/login", "POST", {
      email,
      password,
      ...(tenantSlug ? { tenantSlug } : {}),
    })
  );
  const payload = await res.json();
  return { res, payload };
}

describe("Phase 1: Foundation, Auth, 9-Role RBAC & Strict Tenant Isolation", () => {
  let alphaTenantId = "";
  let betaTenantId = "";
  let alphaOpsDeptId = "";
  let alphaItDeptId = "";
  let betaDeptId = "";

  beforeAll(async () => {
    await resetDbSingletonForTests();
    await ensureMigrated();
    await seedDatabase();

    await withSystemDb(async (db) => {
      const [alpha] = await db.select().from(tenants).where(eq(tenants.slug, "alphacorp"));
      const [beta] = await db.select().from(tenants).where(eq(tenants.slug, "betaindustries"));
      alphaTenantId = alpha.id;
      betaTenantId = beta.id;

      const alphaDepts = await db
        .select()
        .from(departments)
        .where(eq(departments.tenantId, alphaTenantId));
      alphaOpsDeptId = alphaDepts.find((d) => d.code === "OPS")!.id;
      alphaItDeptId = alphaDepts.find((d) => d.code === "IT")!.id;

      const [bDept] = await db
        .select()
        .from(departments)
        .where(eq(departments.tenantId, betaTenantId));
      betaDeptId = bDept.id;
    });
  });

  beforeEach(() => {
    resetRateLimits();
  });

  afterAll(async () => {
    await resetDbSingletonForTests();
  });

  describe("Health Check", () => {
    it("GET /api/v1/health returns 200 healthy against real PGlite DB", async () => {
      const res = await healthGet(new Request("http://localhost/api/v1/health"));
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.success).toBe(true);
      expect(body.data.status).toBe("healthy");
      expect(body.data.service).toBe("procureflow-ai");
      expect(body.data.dbMode).toBe("pglite");
    });
  });

  describe("Auth Lifecycle", () => {
    it("logs in AlphaCorp admin, BetaIndustries admin, and Super Admin", async () => {
      const alpha = await loginAs("admin@alphacorp.demo");
      expect(alpha.res.status).toBe(200);
      expect(alpha.payload.success).toBe(true);
      expect(alpha.payload.data.user.email).toBe("admin@alphacorp.demo");
      expect(alpha.payload.data.user.role).toBe("COMPANY_ADMIN");
      expect(alpha.payload.data.user.tenantId).toBe(alphaTenantId);
      expect(alpha.payload.data.token).toBeTruthy();

      const beta = await loginAs("admin@betaindustries.demo");
      expect(beta.res.status).toBe(200);
      expect(beta.payload.success).toBe(true);
      expect(beta.payload.data.user.role).toBe("COMPANY_ADMIN");
      expect(beta.payload.data.user.tenantId).toBe(betaTenantId);

      const superAdmin = await loginAs("superadmin@procureflow.ai");
      expect(superAdmin.res.status).toBe(200);
      expect(superAdmin.payload.success).toBe(true);
      expect(superAdmin.payload.data.user.role).toBe("SUPER_ADMIN");
      expect(superAdmin.payload.data.user.isSuperAdmin).toBe(true);
    });

    it("rejects invalid password with 401 UNAUTHORIZED", async () => {
      const { res, payload } = await loginAs("admin@alphacorp.demo", "WrongPassword123!");
      expect(res.status).toBe(401);
      expect(payload.success).toBe(false);
      expect(payload.error.code).toBe("UNAUTHORIZED");
    });

    it("GET /api/v1/auth/me returns authenticated user and role permissions", async () => {
      const { payload: loginData } = await loginAs("admin@alphacorp.demo");
      const token: string = loginData.data.token;

      const meRes = await meGet(
        jsonReq("http://localhost/api/v1/auth/me", "GET", undefined, {
          authorization: `Bearer ${token}`,
        })
      );
      expect(meRes.status).toBe(200);
      const meBody = await meRes.json();
      expect(meBody.success).toBe(true);
      expect(meBody.data.user.email).toBe("admin@alphacorp.demo");
      expect(meBody.data.user.tenantId).toBe(alphaTenantId);
      expect(meBody.data.permissions).toEqual(ROLE_PERMISSION_MATRIX.COMPANY_ADMIN);

      const unauthRes = await meGet(new Request("http://localhost/api/v1/auth/me"));
      expect(unauthRes.status).toBe(401);
    });

    it("POST /api/v1/auth/register creates tenant, COMPANY_ADMIN user, default department, and warehouse", async () => {
      const regRes = await registerPost(
        jsonReq("http://localhost/api/v1/auth/register", "POST", {
          companyName: "Gamma Logistics Pvt Ltd",
          tenantSlug: "gamma-logistics",
          fullName: "Meera Nair",
          email: "founder@gammalogistics.demo",
          password: "GammaPassword@2026",
          currency: "INR",
        })
      );
      expect(regRes.status).toBe(201);
      const regBody = await regRes.json();
      expect(regBody.success).toBe(true);
      expect(regBody.data.user.role).toBe("COMPANY_ADMIN");
      expect(regBody.data.user.tenantSlug).toBe("gamma-logistics");
      expect(regBody.data.token).toBeTruthy();

      const newTenantId: string = regBody.data.user.tenantId;
      const newUserId: string = regBody.data.user.userId;

      await withSystemDb(async (db) => {
        const [tenantRow] = await db.select().from(tenants).where(eq(tenants.id, newTenantId));
        expect(tenantRow).toBeDefined();
        expect(tenantRow.name).toBe("Gamma Logistics Pvt Ltd");

        const [deptRow] = await db
          .select()
          .from(departments)
          .where(eq(departments.tenantId, newTenantId));
        expect(deptRow).toBeDefined();
        expect(deptRow.code).toBe("OPS");

        const [whRow] = await db
          .select()
          .from(warehouses)
          .where(eq(warehouses.tenantId, newTenantId));
        expect(whRow).toBeDefined();
        expect(whRow.code).toBe("WH-MAIN-01");

        const [membershipRow] = await db
          .select()
          .from(memberships)
          .where(and(eq(memberships.tenantId, newTenantId), eq(memberships.userId, newUserId)));
        expect(membershipRow).toBeDefined();
        expect(membershipRow.status).toBe("ACTIVE");
      });
    });

    it("user invite + accept-invite activates membership and allows login", async () => {
      const { payload: adminLogin } = await loginAs("admin@alphacorp.demo");
      const adminToken: string = adminLogin.data.token;

      const invitedEmail = "invited.buyer@alphacorp.demo";
      const inviteRes = await usersInvitePost(
        jsonReq(
          "http://localhost/api/v1/users/invite",
          "POST",
          {
            email: invitedEmail,
            fullName: "Kiran Deshmukh",
            roleKey: "PURCHASE_EXECUTIVE",
            departmentId: alphaOpsDeptId,
          },
          { authorization: `Bearer ${adminToken}` }
        )
      );
      expect(inviteRes.status).toBe(201);
      const inviteBody = await inviteRes.json();
      expect(inviteBody.success).toBe(true);
      expect(inviteBody.data.status).toBe("INVITED");
      expect(inviteBody.data.inviteToken).toBeTruthy();

      const inviteToken: string = inviteBody.data.inviteToken;
      const membershipId: string = inviteBody.data.membershipId;

      const acceptRes = await acceptInvitePost(
        jsonReq("http://localhost/api/v1/auth/accept-invite", "POST", {
          token: inviteToken,
          password: "InvitedUser@2026!",
          fullName: "Kiran Deshmukh (Active)",
        })
      );
      expect(acceptRes.status).toBe(200);
      const acceptBody = await acceptRes.json();
      expect(acceptBody.success).toBe(true);
      expect(acceptBody.data.user.email).toBe(invitedEmail);
      expect(acceptBody.data.user.role).toBe("PURCHASE_EXECUTIVE");

      await withSystemDb(async (db) => {
        const [m] = await db
          .select()
          .from(memberships)
          .where(eq(memberships.id, membershipId));
        expect(m.status).toBe("ACTIVE");
        expect(m.inviteTokenHash).toBeNull();
      });

      const loginCheck = await loginAs(invitedEmail, "InvitedUser@2026!");
      expect(loginCheck.res.status).toBe(200);
      expect(loginCheck.payload.data.user.fullName).toBe("Kiran Deshmukh (Active)");
    });

    it("forgot-password + reset-password updates password and permits login with new password", async () => {
      const targetEmail = "invited.buyer@alphacorp.demo";

      const forgotRes = await forgotPasswordPost(
        jsonReq("http://localhost/api/v1/auth/forgot-password", "POST", {
          email: targetEmail,
        })
      );
      expect(forgotRes.status).toBe(200);
      const forgotBody = await forgotRes.json();
      expect(forgotBody.success).toBe(true);
      expect(forgotBody.data.accepted).toBe(true);

      // Verify resetTokenHash was generated in DB, then bind a known test token hash
      // to exercise the real token verification + expiry check in /api/v1/auth/reset-password.
      const testResetToken = "test-reset-token-secure-1234567890abcdef";
      await withSystemDb(async (db) => {
        const [userRow] = await db.select().from(users).where(eq(users.email, targetEmail));
        expect(userRow.resetTokenHash).toBeTruthy();
        expect(userRow.resetTokenExpiresAt).toBeTruthy();
        expect(userRow.resetTokenExpiresAt!.getTime()).toBeGreaterThan(Date.now());

        await db
          .update(users)
          .set({ resetTokenHash: hashToken(testResetToken) })
          .where(eq(users.id, userRow.id));
      });

      const newPassword = "ResetPassword@2026!";
      const resetRes = await resetPasswordPost(
        jsonReq("http://localhost/api/v1/auth/reset-password", "POST", {
          token: testResetToken,
          newPassword,
        })
      );
      expect(resetRes.status).toBe(200);
      const resetBody = await resetRes.json();
      expect(resetBody.success).toBe(true);
      expect(resetBody.data.reset).toBe(true);

      const oldLogin = await loginAs(targetEmail, "InvitedUser@2026!");
      expect(oldLogin.res.status).toBe(401);

      const newLogin = await loginAs(targetEmail, newPassword);
      expect(newLogin.res.status).toBe(200);
      expect(newLogin.payload.data.user.email).toBe(targetEmail);
    });
  });

  describe("9-Role RBAC Enforcement", () => {
    const roleEmailMap: Record<RoleKey, string> = {
      SUPER_ADMIN: "superadmin@procureflow.ai",
      COMPANY_ADMIN: "admin@alphacorp.demo",
      PROCUREMENT_MANAGER: "procurement@alphacorp.demo",
      PURCHASE_EXECUTIVE: "buyer@alphacorp.demo",
      DEPARTMENT_MANAGER: "deptmgr@alphacorp.demo",
      WAREHOUSE_MANAGER: "warehouse@alphacorp.demo",
      FINANCE_EXECUTIVE: "finance@alphacorp.demo",
      MANAGEMENT: "management@alphacorp.demo",
      SUPPLIER: "supplier1@alphacorp.demo",
    };

    const tokens = new Map<RoleKey, string>();

    beforeAll(async () => {
      resetRateLimits();
      for (const roleKey of ROLE_KEYS) {
        const { res, payload } = await loginAs(roleEmailMap[roleKey]);
        expect(res.status).toBe(200);
        expect(payload.data.user.role).toBe(roleKey);
        tokens.set(roleKey, payload.data.token);
      }
    });

    it("authenticates all 9 roles with exact expected permission sets via /api/v1/auth/me", async () => {
      expect(ROLE_KEYS).toHaveLength(9);
      for (const roleKey of ROLE_KEYS) {
        const res = await meGet(
          jsonReq("http://localhost/api/v1/auth/me", "GET", undefined, {
            authorization: `Bearer ${tokens.get(roleKey)!}`,
          })
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.user.role).toBe(roleKey);
        expect(body.data.permissions).toEqual(ROLE_PERMISSION_MATRIX[roleKey]);
      }
    });

    it("only SUPER_ADMIN can access /api/v1/platform/tenants (all other roles get 403)", async () => {
      const superRes = await platformTenantsGet(
        jsonReq("http://localhost/api/v1/platform/tenants", "GET", undefined, {
          authorization: `Bearer ${tokens.get("SUPER_ADMIN")!}`,
        })
      );
      expect(superRes.status).toBe(200);
      const superBody = await superRes.json();
      expect(superBody.data.length).toBeGreaterThanOrEqual(2);

      const superCreateRes = await platformTenantsPost(
        jsonReq(
          "http://localhost/api/v1/platform/tenants",
          "POST",
          {
            name: "Delta Energy Corp",
            slug: "delta-energy",
            currency: "INR",
          },
          { authorization: `Bearer ${tokens.get("SUPER_ADMIN")!}` }
        )
      );
      expect(superCreateRes.status).toBe(201);

      for (const roleKey of ROLE_KEYS) {
        if (roleKey === "SUPER_ADMIN") continue;
        const deniedRes = await platformTenantsGet(
          jsonReq("http://localhost/api/v1/platform/tenants", "GET", undefined, {
            authorization: `Bearer ${tokens.get(roleKey)!}`,
          })
        );
        expect(deniedRes.status).toBe(403);
        const deniedBody = await deniedRes.json();
        expect(deniedBody.error.code).toBe("FORBIDDEN");
      }
    });

    it("denies PURCHASE_EXECUTIVE and SUPPLIER access to settings/company, users/invite, and audit-logs (403)", async () => {
      for (const roleKey of ["PURCHASE_EXECUTIVE", "SUPPLIER"] as const) {
        const token = tokens.get(roleKey)!;

        const settingsGetRes = await companySettingsGet(
          jsonReq("http://localhost/api/v1/settings/company", "GET", undefined, {
            authorization: `Bearer ${token}`,
          })
        );
        expect(settingsGetRes.status).toBe(403);

        const settingsPatchRes = await companySettingsPatch(
          jsonReq(
            "http://localhost/api/v1/settings/company",
            "PATCH",
            { name: "Tampered Name" },
            { authorization: `Bearer ${token}` }
          )
        );
        expect(settingsPatchRes.status).toBe(403);

        const inviteRes = await usersInvitePost(
          jsonReq(
            "http://localhost/api/v1/users/invite",
            "POST",
            {
              email: `blocked-${roleKey.toLowerCase()}@alphacorp.demo`,
              fullName: "Blocked User",
              roleKey: "PURCHASE_EXECUTIVE",
            },
            { authorization: `Bearer ${token}` }
          )
        );
        expect(inviteRes.status).toBe(403);

        const auditRes = await auditLogsGet(
          jsonReq("http://localhost/api/v1/audit-logs", "GET", undefined, {
            authorization: `Bearer ${token}`,
          })
        );
        expect(auditRes.status).toBe(403);
      }
    });

    it("allows COMPANY_ADMIN to read/update company settings and read audit logs", async () => {
      const adminToken = tokens.get("COMPANY_ADMIN")!;
      const getRes = await companySettingsGet(
        jsonReq("http://localhost/api/v1/settings/company", "GET", undefined, {
          authorization: `Bearer ${adminToken}`,
        })
      );
      expect(getRes.status).toBe(200);

      const patchRes = await companySettingsPatch(
        jsonReq(
          "http://localhost/api/v1/settings/company",
          "PATCH",
          { settings: { approvalAutoEscalateHours: 36 } },
          { authorization: `Bearer ${adminToken}` }
        )
      );
      expect(patchRes.status).toBe(200);
      const patchBody = await patchRes.json();
      expect(patchBody.data.settings.approvalAutoEscalateHours).toBe(36);

      const auditRes = await auditLogsGet(
        jsonReq("http://localhost/api/v1/audit-logs", "GET", undefined, {
          authorization: `Bearer ${adminToken}`,
        })
      );
      expect(auditRes.status).toBe(200);
      const auditBody = await auditRes.json();
      expect(auditBody.data.some((row: { action: string }) => row.action === "COMPANY_SETTINGS_UPDATED")).toBe(
        true
      );
    });

    it("scopes DEPARTMENT_MANAGER budget view to their own department only", async () => {
      const deptMgrToken = tokens.get("DEPARTMENT_MANAGER")!;
      const adminToken = tokens.get("COMPANY_ADMIN")!;

      // Company Admin sees both OPS and IT budgets
      const adminBudgetsRes = await budgetsGet(
        jsonReq("http://localhost/api/v1/budgets", "GET", undefined, {
          authorization: `Bearer ${adminToken}`,
        })
      );
      expect(adminBudgetsRes.status).toBe(200);
      const adminBudgets = (await adminBudgetsRes.json()).data as Array<{ departmentId: string }>;
      expect(adminBudgets.some((b) => b.departmentId === alphaOpsDeptId)).toBe(true);
      expect(adminBudgets.some((b) => b.departmentId === alphaItDeptId)).toBe(true);

      // Department Manager (assigned to OPS) sees ONLY OPS budget
      const mgrBudgetsRes = await budgetsGet(
        jsonReq("http://localhost/api/v1/budgets", "GET", undefined, {
          authorization: `Bearer ${deptMgrToken}`,
        })
      );
      expect(mgrBudgetsRes.status).toBe(200);
      const mgrBudgets = (await mgrBudgetsRes.json()).data as Array<{
        departmentId: string;
        departmentCode: string;
      }>;
      expect(mgrBudgets.length).toBeGreaterThan(0);
      expect(mgrBudgets.every((b) => b.departmentId === alphaOpsDeptId)).toBe(true);
      expect(mgrBudgets.some((b) => b.departmentId === alphaItDeptId)).toBe(false);

      // Explicit cross-department query is rejected with 403 FORBIDDEN_RESOURCE_SCOPE
      const crossDeptRes = await budgetsGet(
        jsonReq(
          `http://localhost/api/v1/budgets?departmentId=${alphaItDeptId}`,
          "GET",
          undefined,
          { authorization: `Bearer ${deptMgrToken}` }
        )
      );
      expect(crossDeptRes.status).toBe(403);
      const crossDeptBody = await crossDeptRes.json();
      expect(crossDeptBody.error.code).toBe("FORBIDDEN_RESOURCE_SCOPE");
    });
  });

  describe("Strict Tenant Isolation (AlphaCorp vs BetaIndustries)", () => {
    it("API level: AlphaCorp user passing x-tenant-id or ?tenantId of BetaIndustries gets 403 FORBIDDEN_TENANT_ACCESS", async () => {
      const { payload: alphaLogin } = await loginAs("admin@alphacorp.demo");
      const alphaToken: string = alphaLogin.data.token;

      const headerAttack = await departmentsGet(
        jsonReq("http://localhost/api/v1/departments", "GET", undefined, {
          authorization: `Bearer ${alphaToken}`,
          "x-tenant-id": betaTenantId,
        })
      );
      expect(headerAttack.status).toBe(403);
      const headerBody = await headerAttack.json();
      expect(headerBody.error.code).toBe("FORBIDDEN_TENANT_ACCESS");

      const queryAttack = await budgetsGet(
        jsonReq(`http://localhost/api/v1/budgets?tenantId=${betaTenantId}`, "GET", undefined, {
          authorization: `Bearer ${alphaToken}`,
        })
      );
      expect(queryAttack.status).toBe(403);
      const queryBody = await queryAttack.json();
      expect(queryBody.error.code).toBe("FORBIDDEN_TENANT_ACCESS");
    });

    it("API level: AlphaCorp /departments, /users, and /budgets contain zero BetaIndustries records", async () => {
      const { payload: alphaLogin } = await loginAs("admin@alphacorp.demo");
      const alphaToken: string = alphaLogin.data.token;

      const { payload: betaLogin } = await loginAs("admin@betaindustries.demo");
      const betaToken: string = betaLogin.data.token;

      const [alphaDeptsRes, betaDeptsRes] = await Promise.all([
        departmentsGet(
          jsonReq("http://localhost/api/v1/departments", "GET", undefined, {
            authorization: `Bearer ${alphaToken}`,
          })
        ),
        departmentsGet(
          jsonReq("http://localhost/api/v1/departments", "GET", undefined, {
            authorization: `Bearer ${betaToken}`,
          })
        ),
      ]);
      expect(alphaDeptsRes.status).toBe(200);
      expect(betaDeptsRes.status).toBe(200);

      const alphaDepts = (await alphaDeptsRes.json()).data as Array<{
        id: string;
        tenantId: string;
        code: string;
      }>;
      const betaDepts = (await betaDeptsRes.json()).data as Array<{
        id: string;
        tenantId: string;
        code: string;
      }>;
      expect(alphaDepts.length).toBeGreaterThanOrEqual(2);
      expect(alphaDepts.every((d) => d.tenantId === alphaTenantId)).toBe(true);
      expect(alphaDepts.some((d) => d.id === betaDeptId || d.code === "RET")).toBe(false);
      expect(betaDepts.every((d) => d.tenantId === betaTenantId)).toBe(true);

      const alphaUsersRes = await usersGet(
        jsonReq("http://localhost/api/v1/users?pageSize=50", "GET", undefined, {
          authorization: `Bearer ${alphaToken}`,
        })
      );
      expect(alphaUsersRes.status).toBe(200);
      const alphaUsers = (await alphaUsersRes.json()).data as Array<{ email: string }>;
      expect(alphaUsers.some((u) => u.email.endsWith("@betaindustries.demo"))).toBe(false);
      expect(alphaUsers.some((u) => u.email === "admin@alphacorp.demo")).toBe(true);

      const alphaBudgetsRes = await budgetsGet(
        jsonReq("http://localhost/api/v1/budgets?pageSize=50", "GET", undefined, {
          authorization: `Bearer ${alphaToken}`,
        })
      );
      expect(alphaBudgetsRes.status).toBe(200);
      const alphaBudgets = (await alphaBudgetsRes.json()).data as Array<{
        tenantId: string;
        departmentId: string;
      }>;
      expect(alphaBudgets.every((b) => b.tenantId === alphaTenantId)).toBe(true);
      expect(alphaBudgets.some((b) => b.departmentId === betaDeptId)).toBe(false);
    });

    it("PostgreSQL RLS level: withTenantContext(AlphaCorp) hides BetaIndustries rows and blocks cross-tenant INSERT", async () => {
      await withTenantContext({ tenantId: alphaTenantId, role: "COMPANY_ADMIN" }, async (tx) => {
        // Explicit query for BetaIndustries tenantId must return 0 rows under RLS
        const leakedDepts = await tx
          .select()
          .from(departments)
          .where(eq(departments.tenantId, betaTenantId));
        expect(leakedDepts).toHaveLength(0);

        const leakedBudgets = await tx
          .select()
          .from(budgets)
          .where(eq(budgets.tenantId, betaTenantId));
        expect(leakedBudgets).toHaveLength(0);

        // Positive check: AlphaCorp's own departments are visible
        const ownDepts = await tx.select().from(departments);
        expect(ownDepts.length).toBeGreaterThanOrEqual(2);
        expect(ownDepts.every((d) => d.tenantId === alphaTenantId)).toBe(true);

        // Attempting to INSERT a BetaIndustries department inside AlphaCorp RLS context must throw
        await expect(
          tx.insert(departments).values({
            tenantId: betaTenantId,
            code: "RLS-BREACH",
            name: "Cross-Tenant RLS Injection",
          })
        ).rejects.toThrow(/row-level security/i);
      });
    });
  });

  describe("Append-Only Audit Ledger Immutability", () => {
    it("prevents UPDATE and DELETE on audit_logs via PostgreSQL trigger", async () => {
      const inserted = await withSystemDb(async (db) => {
        const [row] = await db
          .insert(auditLogs)
          .values({
            tenantId: alphaTenantId,
            action: "TEST_IMMUTABILITY_EVENT",
            entityType: "tenant",
            entityId: alphaTenantId,
            afterState: { immutable: true },
          })
          .returning();
        return row;
      });

      expect(inserted).toBeDefined();

      await expect(
        withSystemDb(async (db) =>
          db
            .update(auditLogs)
            .set({ action: "TAMPERED_ACTION" })
            .where(eq(auditLogs.id, inserted.id))
        )
      ).rejects.toThrow(/append-only/i);

      await expect(
        withSystemDb(async (db) =>
          db.delete(auditLogs).where(eq(auditLogs.id, inserted.id))
        )
      ).rejects.toThrow(/append-only/i);
    });
  });
});
