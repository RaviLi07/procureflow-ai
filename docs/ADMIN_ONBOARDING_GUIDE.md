# ProcureFlow AI — Administrator Onboarding Guide

This guide walks **Super Admins** (platform operators) and **Company Admins** (tenant administrators) through provisioning organizations, structuring departments and budgets, configuring approval workflows, inviting users, and verifying suppliers.

---

## Part A: Super Admin Platform Setup

**Portal Page:** `/platform`  
**Seeded Super Admin (Demo/Pilot):** `superadmin@procureflow.ai` / `ProcureFlow@2026!`

### Step 1: Authenticate as Super Admin
Sign in at `/login` or via `POST /api/v1/auth/login`:
```json
{
  "email": "superadmin@procureflow.ai",
  "password": "ProcureFlow@2026!"
}
```
Verify platform metrics via `GET /api/v1/platform/metrics` to review total/active/suspended tenants, users, memberships, and cross-tenant procurement volume.

### Step 2: Provision a New Tenant Organization
In `/platform` or via `POST /api/v1/platform/tenants`, create an isolated tenant along with its initial `COMPANY_ADMIN`, default `OPS` department, and `WH-MAIN-01` warehouse:
```json
{
  "name": "Acme Precision Engineering Pvt Ltd",
  "slug": "acme-precision",
  "gstin": "27AAACA9900B1Z4",
  "pan": "AAACA9900B",
  "currency": "INR",
  "fiscalYearStartMonth": 4,
  "status": "ACTIVE",
  "settings": {
    "approvalAutoEscalateHours": 48,
    "threeWayMatchTolerancePct": 0
  },
  "adminUser": {
    "email": "admin@acme.example.com",
    "fullName": "Meera Nair",
    "password": "StrongInitialPassword!23"
  }
}
```
*(Self-service organization signup is also supported via `POST /api/v1/auth/register`.)*

### Step 3: Manage Tenant Lifecycle
Use `PATCH /api/v1/platform/tenants/[id]` to update `status` (`ACTIVE`, `TRIAL`, or `SUSPENDED`), tax IDs, or settings. Setting `status: "SUSPENDED"` immediately blocks login and API access for all non-super-admin members of that tenant.

### Step 4: Cross-Tenant Oversight
Super Admins can pass `x-tenant-id: <tenantUuid>` (or `?tenantId=<tenantUuid>`) to inspect tenant records and review cross-tenant `audit_logs` via `GET /api/v1/audit-logs`.

---

## Part B: Company Admin Organization Setup

**Portal Pages:** `/settings`, `/approvals`, `/suppliers`

### Step 1: Verify Company Profile & Tax Settings (`/settings`)
Review and update organization tax registration, currency, and match/escalation policies via `PATCH /api/v1/settings/company`:
- `name`, `gstin`, `pan`, `currency` (3-letter ISO code, default `INR`)
- `fiscalYearStartMonth` (`1`–`12`, default `4` for April–March fiscal years)
- `settings.approvalAutoEscalateHours` and `settings.threeWayMatchTolerancePct`

### Step 2: Create Departments & Assign Managers (`/settings`)
Create cost centers via `POST /api/v1/departments`:
```json
{
  "code": "OPS",
  "name": "Operations & Production",
  "isActive": true
}
```
*(After inviting your Department Manager users in Step 6, assign `managerUserId` to bind department leadership.)*

### Step 3: Configure Warehouses, Categories & Product Catalog (`/settings`)
1. **Warehouses** (`POST /api/v1/warehouses`): Define plant/fulfillment locations (`code`, `name`, `address`).
2. **Product Categories** (`POST /api/v1/categories`): Define spend/item classifications (`code`, `name`, optional `parentId`).
3. **Products / SKUs** (`POST /api/v1/products`): Register SKU master records with `sku`, `name`, `categoryId`, `unitOfMeasure`, `hsnSacCode`, `defaultTaxRate`, `standardUnitCost`, `reorderLevel`, `reorderQuantity`, and `isBatchTracked`.

### Step 4: Allocate Department Budgets (`/settings`)
Create fiscal-year budget envelopes via `POST /api/v1/budgets`:
```json
{
  "departmentId": "<department-uuid>",
  "fiscalYear": "FY2026-27",
  "categoryId": null,
  "allocatedAmount": 5000000
}
```
- **Available Budget Formula:** `availableAmount = allocatedAmount - (reservedAmount + spentAmount)`.
- Submitting a requisition atomically validates and increments `reservedAmount`; approving the final invoice converts the expenditure into `spentAmount`.

### Step 5: Configure Multi-Tier Approval Workflows (`/approvals`)
Create amount-banded approval rules via `POST /api/v1/approvals/workflows`:
```json
{
  "name": "High Value Multi-Tier Approval (> 2L)",
  "minAmount": 200000.01,
  "maxAmount": null,
  "priority": 20,
  "stepsConfig": [
    { "stepOrder": 1, "roleKey": "DEPARTMENT_MANAGER", "mandatory": true },
    { "stepOrder": 2, "roleKey": "PROCUREMENT_MANAGER", "mandatory": true },
    { "stepOrder": 3, "roleKey": "FINANCE_EXECUTIVE", "mandatory": true }
  ]
}
```
Lower-value tiers (e.g., `0` to `200000`) can require only `DEPARTMENT_MANAGER`. When a requisition is submitted, ProcureFlow AI matches the highest-priority active workflow covering the requisition's department, category, and `estimated_total`.

### Step 6: Invite Users & Assign Roles (`/settings`)
Invite internal team members via `POST /api/v1/users/invite`:
```json
{
  "email": "deptmgr@acme.example.com",
  "fullName": "Neha Kapoor",
  "roleKey": "DEPARTMENT_MANAGER",
  "departmentId": "<ops-department-uuid>"
}
```
- If `password` is omitted, the endpoint returns a one-time `inviteToken` and marks the membership `INVITED`. The user redeems it at `/api/v1/auth/accept-invite` to set their password and activate their session.
- If `password` is provided by an admin, the membership is created as `ACTIVE` immediately.
- Use `PATCH /api/v1/users/[id]/role` to update `roleKey`, `departmentId`, `supplierId`, or `status`.

### Step 7: Onboard & Verify Suppliers (`/suppliers`)
Only `VERIFIED` suppliers can be invited to RFQs or receive Purchase Orders:
1. **Create Supplier** (`POST /api/v1/suppliers`): Enter `supplierCode`, `legalName`, `gstin`, `pan`, `email`, `categories`, `paymentTermsDays` (created with `verificationStatus: "PENDING"`).
2. **Attach Compliance Documents** (`POST /api/v1/suppliers/[id]/documents`): Upload GST certificate, PAN, cancelled cheque, ISO/MSME certificates with SHA-256 checksum metadata.
3. **Verify Supplier** (`POST /api/v1/suppliers/[id]/verify`):
   ```json
   {
     "status": "VERIFIED",
     "reason": "GSTIN, PAN, and bank details verified."
   }
   ```
4. **Provision Supplier Portal Login** (`POST /api/v1/users/invite`): Invite the vendor contact with `roleKey: "SUPPLIER"` and `supplierId: "<supplier-uuid>"`. PostgreSQL restrictive RLS ensures they can only view RFQs they are invited to and manage their own quotations, POs, and invoices.
