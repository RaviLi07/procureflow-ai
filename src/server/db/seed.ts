import { eq } from "drizzle-orm";
import { withSystemDb, ensureMigrated, type AppDatabase } from "./client";
import {
  tenants,
  users,
  roles,
  permissions,
  rolePermissions,
  departments,
  productCategories,
  products,
  warehouses,
  suppliers,
  memberships,
  budgets,
  approvalWorkflows,
} from "./schema";
import { ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { PERMISSIONS, ROLE_PERMISSION_MATRIX, getRoleLabel } from "@/lib/contracts/rbac";
import { hashPassword } from "../auth/password";

export const DEMO_PASSWORD = "ProcureFlow@2026!";

export async function seedDatabase(existingTx?: AppDatabase) {
  const runSeed = async (tx: AppDatabase) => {
    const existingRoles = await tx.select().from(roles);
    if (existingRoles.length >= ROLE_KEYS.length) {
      const existingTenants = await tx.select().from(tenants);
      if (existingTenants.length >= 2) {
        return { alreadySeeded: true, tenants: existingTenants };
      }
    }

    // 1. Seed Roles & Permissions
    const roleMap = new Map<RoleKey, string>();
    for (const roleKey of ROLE_KEYS) {
      const [existing] = await tx.select().from(roles).where(eq(roles.key, roleKey));
      if (existing) {
        roleMap.set(roleKey, existing.id);
      } else {
        const [inserted] = await tx
          .insert(roles)
          .values({
            key: roleKey,
            name: getRoleLabel(roleKey),
            description: `System role: ${getRoleLabel(roleKey)}`,
            isSystem: true,
          })
          .returning();
        roleMap.set(roleKey, inserted.id);
      }
    }

    const permMap = new Map<string, string>();
    for (const permKey of PERMISSIONS) {
      const [existing] = await tx.select().from(permissions).where(eq(permissions.key, permKey));
      if (existing) {
        permMap.set(permKey, existing.id);
      } else {
        const [inserted] = await tx
          .insert(permissions)
          .values({
            key: permKey,
            module: permKey.split(":")[0],
            description: `Permission ${permKey}`,
          })
          .returning();
        permMap.set(permKey, inserted.id);
      }
    }

    for (const roleKey of ROLE_KEYS) {
      const roleId = roleMap.get(roleKey)!;
      for (const permKey of ROLE_PERMISSION_MATRIX[roleKey]) {
        const permissionId = permMap.get(permKey)!;
        await tx
          .insert(rolePermissions)
          .values({ roleId, permissionId })
          .onConflictDoNothing();
      }
    }

    const pwHash = await hashPassword(DEMO_PASSWORD);

    // 2. Create 2 Isolated Demo Tenants (AlphaCorp & BetaIndustries)
    const [alphaTenant] = await tx
      .insert(tenants)
      .values({
        name: "AlphaCorp Manufacturing Pvt Ltd",
        slug: "alphacorp",
        gstin: "27AABCA1234F1Z5",
        pan: "AABCA1234F",
        currency: "INR",
        fiscalYearStartMonth: 4,
        status: "ACTIVE",
        settings: { approvalAutoEscalateHours: 48, threeWayMatchTolerancePct: 0 },
      })
      .onConflictDoNothing()
      .returning();

    const [betaTenant] = await tx
      .insert(tenants)
      .values({
        name: "BetaIndustries Retail Ltd",
        slug: "betaindustries",
        gstin: "29AABCB5678G1Z2",
        pan: "AABCB5678G",
        currency: "INR",
        fiscalYearStartMonth: 4,
        status: "ACTIVE",
        settings: { approvalAutoEscalateHours: 24, threeWayMatchTolerancePct: 0 },
      })
      .onConflictDoNothing()
      .returning();

    const alpha =
      alphaTenant ??
      (await tx.select().from(tenants).where(eq(tenants.slug, "alphacorp")))[0];
    const beta =
      betaTenant ??
      (await tx.select().from(tenants).where(eq(tenants.slug, "betaindustries")))[0];

    // 3. Seed Super Admin
    const [superAdmin] = await tx
      .insert(users)
      .values({
        email: "superadmin@procureflow.ai",
        passwordHash: pwHash,
        fullName: "Platform Super Admin",
        isSuperAdmin: true,
        isActive: true,
      })
      .onConflictDoNothing()
      .returning();
    const superAdminUser =
      superAdmin ??
      (await tx.select().from(users).where(eq(users.email, "superadmin@procureflow.ai")))[0];

    await tx
      .insert(memberships)
      .values({
        tenantId: alpha.id,
        userId: superAdminUser.id,
        roleId: roleMap.get("SUPER_ADMIN")!,
        status: "ACTIVE",
      })
      .onConflictDoNothing();

    // 4. Seed AlphaCorp Organization
    const [alphaOpsDept] = await tx
      .insert(departments)
      .values({ tenantId: alpha.id, code: "OPS", name: "Operations & Production" })
      .returning();
    const [alphaItDept] = await tx
      .insert(departments)
      .values({ tenantId: alpha.id, code: "IT", name: "IT & Infrastructure" })
      .returning();

    const [alphaWh1] = await tx
      .insert(warehouses)
      .values({
        tenantId: alpha.id,
        code: "WH-MUM-01",
        name: "Mumbai Central Plant Warehouse",
        address: { city: "Mumbai", state: "Maharashtra", country: "India", pin: "400001" },
      })
      .returning();
    await tx.insert(warehouses).values({
      tenantId: alpha.id,
      code: "WH-PUN-02",
      name: "Pune Assembly Depot",
      address: { city: "Pune", state: "Maharashtra", country: "India", pin: "411001" },
    });

    const [catRaw] = await tx
      .insert(productCategories)
      .values({ tenantId: alpha.id, code: "RAW-MAT", name: "Raw Materials & Metals" })
      .returning();
    const [catIt] = await tx
      .insert(productCategories)
      .values({ tenantId: alpha.id, code: "IT-HW", name: "IT Hardware & Peripherals" })
      .returning();

    await tx.insert(products).values([
      {
        tenantId: alpha.id,
        sku: "ALP-STL-001",
        name: "Industrial Steel Sheet 304 Grade",
        description: "Cold rolled stainless steel sheet 2mm",
        categoryId: catRaw.id,
        unitOfMeasure: "SHEET",
        hsnSacCode: "7219",
        defaultTaxRate: "18.0000",
        standardUnitCost: "4500.0000",
        reorderLevel: "25.0000",
        reorderQuantity: "100.0000",
        isBatchTracked: true,
      },
      {
        tenantId: alpha.id,
        sku: "ALP-LAP-002",
        name: "Enterprise Workstation Laptop 16GB",
        description: "14-inch business laptop with 3-yr warranty",
        categoryId: catIt.id,
        unitOfMeasure: "UNIT",
        hsnSacCode: "8471",
        defaultTaxRate: "18.0000",
        standardUnitCost: "72000.0000",
        reorderLevel: "5.0000",
        reorderQuantity: "10.0000",
        isBatchTracked: false,
      },
      {
        tenantId: alpha.id,
        sku: "ALP-BRG-003",
        name: "Precision CNC Ball Bearing SKF-6205",
        description: "High-speed sealed ball bearing",
        categoryId: catRaw.id,
        unitOfMeasure: "BOX",
        hsnSacCode: "8482",
        defaultTaxRate: "18.0000",
        standardUnitCost: "1200.0000",
        reorderLevel: "15.0000",
        reorderQuantity: "50.0000",
        isBatchTracked: true,
      },
    ]);

    await tx.insert(budgets).values([
      {
        tenantId: alpha.id,
        departmentId: alphaOpsDept.id,
        fiscalYear: "FY2026-27",
        categoryId: null,
        allocatedAmount: "5000000.0000",
        reservedAmount: "0.0000",
        spentAmount: "0.0000",
      },
      {
        tenantId: alpha.id,
        departmentId: alphaItDept.id,
        fiscalYear: "FY2026-27",
        categoryId: null,
        allocatedAmount: "2500000.0000",
        reservedAmount: "0.0000",
        spentAmount: "0.0000",
      },
    ]);

    const [sup1] = await tx
      .insert(suppliers)
      .values({
        tenantId: alpha.id,
        supplierCode: "SUP-ALP-001",
        legalName: "Apex Metals & Alloys Pvt Ltd",
        tradeName: "Apex Metals",
        gstin: "27AAACA8899B1Z1",
        pan: "AAACA8899B",
        email: "supplier1@alphacorp.demo",
        phone: "+91-9820011223",
        categories: ["RAW-MAT"],
        addresses: [{ type: "HEAD_OFFICE", city: "Navi Mumbai", state: "Maharashtra", pin: "400703" }],
        paymentTermsDays: 30,
        verificationStatus: "VERIFIED",
        performanceScore: "92.5000",
        onTimeDeliveryRate: "96.0000",
        qualityRating: "94.0000",
      })
      .returning();

    const [sup2] = await tx
      .insert(suppliers)
      .values({
        tenantId: alpha.id,
        supplierCode: "SUP-ALP-002",
        legalName: "Zenith Industrial & Tech Supplies LLP",
        tradeName: "Zenith Supplies",
        gstin: "27AAACZ4455C1Z8",
        pan: "AAACZ4455C",
        email: "supplier2@alphacorp.demo",
        phone: "+91-9820099887",
        categories: ["RAW-MAT", "IT-HW"],
        addresses: [{ type: "HEAD_OFFICE", city: "Thane", state: "Maharashtra", pin: "400601" }],
        paymentTermsDays: 45,
        verificationStatus: "VERIFIED",
        performanceScore: "87.0000",
        onTimeDeliveryRate: "90.0000",
        qualityRating: "89.0000",
      })
      .returning();

    const alphaUsersSpec: Array<{
      email: string;
      name: string;
      role: RoleKey;
      deptId?: string;
      supplierId?: string;
    }> = [
      { email: "admin@alphacorp.demo", name: "Aarav Mehta (Company Admin)", role: "COMPANY_ADMIN" },
      { email: "procurement@alphacorp.demo", name: "Priya Sharma (Procurement Mgr)", role: "PROCUREMENT_MANAGER" },
      { email: "buyer@alphacorp.demo", name: "Rohan Verma (Purchase Exec)", role: "PURCHASE_EXECUTIVE" },
      { email: "deptmgr@alphacorp.demo", name: "Neha Kapoor (Ops Dept Mgr)", role: "DEPARTMENT_MANAGER", deptId: alphaOpsDept.id },
      { email: "warehouse@alphacorp.demo", name: "Vikram Nair (Warehouse Mgr)", role: "WAREHOUSE_MANAGER" },
      { email: "finance@alphacorp.demo", name: "Ananya Iyer (Finance Exec)", role: "FINANCE_EXECUTIVE" },
      { email: "management@alphacorp.demo", name: "Sanjay Kulkarni (VP Operations)", role: "MANAGEMENT" },
      { email: "supplier1@alphacorp.demo", name: "Apex Metals Portal User", role: "SUPPLIER", supplierId: sup1.id },
      { email: "supplier2@alphacorp.demo", name: "Zenith Supplies Portal User", role: "SUPPLIER", supplierId: sup2.id },
    ];

    let deptMgrId: string | null = null;
    for (const u of alphaUsersSpec) {
      const [createdUser] = await tx
        .insert(users)
        .values({
          email: u.email,
          passwordHash: pwHash,
          fullName: u.name,
          isSuperAdmin: false,
          isActive: true,
        })
        .returning();
      if (u.role === "DEPARTMENT_MANAGER") {
        deptMgrId = createdUser.id;
      }
      await tx.insert(memberships).values({
        tenantId: alpha.id,
        userId: createdUser.id,
        roleId: roleMap.get(u.role)!,
        departmentId: u.deptId ?? null,
        supplierId: u.supplierId ?? null,
        status: "ACTIVE",
      });
    }

    if (deptMgrId) {
      await tx
        .update(departments)
        .set({ managerUserId: deptMgrId })
        .where(eq(departments.id, alphaOpsDept.id));
    }

    await tx.insert(approvalWorkflows).values([
      {
        tenantId: alpha.id,
        name: "Standard Department Approval (Up to 2L)",
        minAmount: "0.0000",
        maxAmount: "200000.0000",
        priority: 10,
        stepsConfig: [
          { stepOrder: 1, roleKey: "DEPARTMENT_MANAGER", mandatory: true },
        ],
      },
      {
        tenantId: alpha.id,
        name: "High Value Multi-Tier Approval (> 2L)",
        minAmount: "200000.0001",
        maxAmount: null,
        priority: 20,
        stepsConfig: [
          { stepOrder: 1, roleKey: "DEPARTMENT_MANAGER", mandatory: true },
          { stepOrder: 2, roleKey: "PROCUREMENT_MANAGER", mandatory: true },
          { stepOrder: 3, roleKey: "FINANCE_EXECUTIVE", mandatory: true },
        ],
      },
    ]);

    // 5. Seed BetaIndustries (Tenant B for strict Tenant Isolation Verification)
    const [betaDept] = await tx
      .insert(departments)
      .values({ tenantId: beta.id, code: "RET", name: "Retail Merchandising" })
      .returning();
    const [betaWh] = await tx
      .insert(warehouses)
      .values({
        tenantId: beta.id,
        code: "WH-BLR-01",
        name: "Bengaluru Fulfillment Hub",
        address: { city: "Bengaluru", state: "Karnataka", country: "India", pin: "560001" },
      })
      .returning();
    const [betaCat] = await tx
      .insert(productCategories)
      .values({ tenantId: beta.id, code: "PKG", name: "Retail Packaging" })
      .returning();
    await tx.insert(products).values({
      tenantId: beta.id,
      sku: "BETA-BOX-001",
      name: "Corrugated Shipping Box Medium",
      categoryId: betaCat.id,
      unitOfMeasure: "PACK",
      defaultTaxRate: "18.0000",
      standardUnitCost: "850.0000",
      reorderLevel: "50.0000",
      reorderQuantity: "200.0000",
    });
    await tx.insert(budgets).values({
      tenantId: beta.id,
      departmentId: betaDept.id,
      fiscalYear: "FY2026-27",
      allocatedAmount: "1500000.0000",
    });
    const [betaSup] = await tx
      .insert(suppliers)
      .values({
        tenantId: beta.id,
        supplierCode: "SUP-BETA-001",
        legalName: "Southern Packagers Pvt Ltd",
        gstin: "29AAACB7788D1Z3",
        email: "supplier@betaindustries.demo",
        verificationStatus: "VERIFIED",
      })
      .returning();

    const betaUsers = [
      { email: "admin@betaindustries.demo", name: "Karthik Rao (Beta Admin)", role: "COMPANY_ADMIN" as RoleKey },
      { email: "buyer@betaindustries.demo", name: "Divya Menon (Beta Buyer)", role: "PURCHASE_EXECUTIVE" as RoleKey },
      { email: "supplier@betaindustries.demo", name: "Southern Packagers Portal", role: "SUPPLIER" as RoleKey, supplierId: betaSup.id },
    ];
    for (const u of betaUsers) {
      const [created] = await tx
        .insert(users)
        .values({
          email: u.email,
          passwordHash: pwHash,
          fullName: u.name,
          isActive: true,
        })
        .returning();
      await tx.insert(memberships).values({
        tenantId: beta.id,
        userId: created.id,
        roleId: roleMap.get(u.role)!,
        departmentId: betaDept.id,
        supplierId: u.supplierId ?? null,
        status: "ACTIVE",
      });
    }

    return {
      alreadySeeded: false,
      alphaTenantId: alpha.id,
      betaTenantId: beta.id,
      alphaWarehouseId: alphaWh1.id,
      betaWarehouseId: betaWh.id,
    };
  };

  if (existingTx) {
    return runSeed(existingTx);
  }
  await ensureMigrated();
  return withSystemDb(runSeed);
}

if (require.main === module) {
  seedDatabase()
    .then((res) => {
      console.log("Seed completed:", res);
      process.exit(0);
    })
    .catch((err) => {
      console.error("Seed failed:", err);
      process.exit(1);
    });
}
