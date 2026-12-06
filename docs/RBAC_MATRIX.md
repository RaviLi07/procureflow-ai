# ProcureFlow AI — RBAC & Scoping Matrix

ProcureFlow AI enforces Role-Based Access Control (RBAC) using **9 system roles** and **39 fine-grained permissions** grouped across **15 modules** ([src/lib/contracts/rbac.ts](../src/lib/contracts/rbac.ts)), backed by database-level Row Level Security ([0002_rls_and_triggers.sql](../src/server/db/migrations/0002_rls_and_triggers.sql)) and handler-level scope assertions ([guard.ts](../src/server/auth/guard.ts)).

---

## 1. System Roles (9 Roles)

| Role Key | Display Label | Typical Persona & Scope |
| --- | --- | --- |
| `SUPER_ADMIN` | Super Admin | Platform operator managing tenants, cross-tenant metrics, and platform audits (`is_super_admin = true`) |
| `COMPANY_ADMIN` | Company Admin | Organization administrator with full tenant configuration, user/role, supplier, procurement, warehouse, and finance permissions |
| `PROCUREMENT_MANAGER` | Procurement Manager | Approves requisitions/POs, configures workflows, verifies suppliers, manages RFQs, and awards quotations |
| `PURCHASE_EXECUTIVE` | Purchase Executive | Creates/submits requisitions, manages suppliers & RFQs, compares quotes, creates/issues/revises POs |
| `DEPARTMENT_MANAGER` | Department Manager | Creates/submits requisitions and approves steps scoped to their assigned `department_id` |
| `WAREHOUSE_MANAGER` | Warehouse Manager | Manages inventory balances, transfers, adjustments, and creates/posts Goods Receipt Notes (GRNs) |
| `FINANCE_EXECUTIVE` | Finance Executive | Approves high-value requisitions, uploads invoices, runs 3-way match, approves/rejects invoices, triggers ERP handoff |
| `MANAGEMENT` | Management | Read-only executive oversight across settings, users, procurement lifecycle, inventory, analytics exports, copilot, and audit logs |
| `SUPPLIER` | Supplier | External vendor portal access strictly scoped to their own `supplier_id` (invited RFQs, quote submission, PO acknowledgment, GRNs, invoices) |

---

## 2. Module-Level Summary Matrix (9 Roles × 15 Modules)

Legend: **Manage** = full write/approve actions in module | **Partial** = subset of module permissions | **Read** = read-only access | **—** = no access

| Module | SUPER_ADMIN | COMPANY_ADMIN | PROCUREMENT_MGR | PURCHASE_EXEC | DEPT_MGR | WAREHOUSE_MGR | FINANCE_EXEC | MANAGEMENT | SUPPLIER |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **1. `platform`** | Manage | — | — | — | — | — | — | — | — |
| **2. `settings`** | — | Manage | Read | — | — | — | — | Read | — |
| **3. `users`** | Manage | Manage | Read | — | — | — | — | Read | — |
| **4. `requisitions`** | Read | Manage | Manage | Manage | Manage (Dept) | Read | Read | Read | — |
| **5. `approvals`** | Read | Manage | Manage | — | Decide (Dept) | — | Decide | Read | — |
| **6. `suppliers`** | Read | Manage | Manage | Partial | Read | Read | Read | Read | Self Read/Edit |
| **7. `rfqs`** | Read | Manage | Manage | Manage | Read | — | Read | Read | Invited Read |
| **8. `quotations`** | Read | Partial (No Submit) | Partial (No Submit) | Read + Compare | Read | — | Read | Read | Self Read + Submit |
| **9. `po`** | Read | Partial (No Ack) | Partial (No Ack) | Manage | Read | Read | Read | Read | Self Read + Ack |
| **10. `inventory`** | Read | Manage | Read | Read | Read | Manage | Read | Read | — |
| **11. `grn`** | Read | Manage | Read | Read | — | Manage | Read | Read | Self Read |
| **12. `invoices`** | Read | Manage | Read | — | — | Read | Manage | Read | Self Read |
| **13. `analytics`** | Read | Export | Export | Read | Read | Read | Export | Export | — |
| **14. `copilot`** | Query | Query | Query | Query | Query | Query | Query | Query | — |
| **15. `audit`** | Read | Read | Read | — | — | — | Read | Read | — |

---

## 3. Granular Permission Matrix (All 39 Permissions)

| Module | Permission Key | SA | CA | PM | PE | DM | WM | FE | MG | SUP |
| --- | --- | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| `platform` | `platform:manage` | ✓ | — | — | — | — | — | — | — | — |
| `settings` | `settings:read` | — | ✓ | ✓ | — | — | — | — | ✓ | — |
| `settings` | `settings:write` | — | ✓ | — | — | — | — | — | — | — |
| `users` | `users:read` | ✓ | ✓ | ✓ | — | — | — | — | ✓ | — |
| `users` | `users:manage` | ✓ | ✓ | — | — | — | — | — | — | — |
| `requisitions` | `requisitions:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `requisitions` | `requisitions:create` | — | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| `requisitions` | `requisitions:edit` | — | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| `requisitions` | `requisitions:submit` | — | ✓ | ✓ | ✓ | ✓ | — | — | — | — |
| `approvals` | `approvals:read` | ✓ | ✓ | ✓ | — | ✓ | — | ✓ | ✓ | — |
| `approvals` | `approvals:decide` | — | ✓ | ✓ | — | ✓ | — | ✓ | — | — |
| `approvals` | `approvals:configure` | — | ✓ | ✓ | — | — | — | — | — | — |
| `suppliers` | `suppliers:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `suppliers` | `suppliers:manage` | — | ✓ | ✓ | ✓ | — | — | — | — | — |
| `suppliers` | `suppliers:verify` | — | ✓ | ✓ | — | — | — | — | — | — |
| `rfqs` | `rfqs:read` | ✓ | ✓ | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| `rfqs` | `rfqs:manage` | — | ✓ | ✓ | ✓ | — | — | — | — | — |
| `quotations` | `quotations:read` | ✓ | ✓ | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ |
| `quotations` | `quotations:submit` | — | — | — | — | — | — | — | — | ✓ |
| `quotations` | `quotations:compare` | — | ✓ | ✓ | ✓ | — | — | — | — | — |
| `quotations` | `quotations:award` | — | ✓ | ✓ | — | — | — | — | — | — |
| `po` | `po:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `po` | `po:manage` | — | ✓ | ✓ | ✓ | — | — | — | — | — |
| `po` | `po:approve` | — | ✓ | ✓ | — | — | — | — | — | — |
| `po` | `po:acknowledge` | — | — | — | — | — | — | — | — | ✓ |
| `inventory` | `inventory:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `inventory` | `inventory:manage` | — | ✓ | — | — | — | ✓ | — | — | — |
| `grn` | `grn:read` | ✓ | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ | ✓ |
| `grn` | `grn:manage` | — | ✓ | — | — | — | ✓ | — | — | — |
| `grn` | `grn:post` | — | ✓ | — | — | — | ✓ | — | — | — |
| `invoices` | `invoices:read` | ✓ | ✓ | ✓ | — | — | ✓ | ✓ | ✓ | ✓ |
| `invoices` | `invoices:manage` | — | ✓ | — | — | — | — | ✓ | — | — |
| `invoices` | `invoices:match` | — | ✓ | — | — | — | — | ✓ | — | — |
| `invoices` | `invoices:approve` | — | ✓ | — | — | — | — | ✓ | — | — |
| `invoices` | `invoices:handoff` | — | ✓ | — | — | — | — | ✓ | — | — |
| `analytics` | `analytics:read` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `analytics` | `analytics:export` | — | ✓ | ✓ | — | — | — | ✓ | ✓ | — |
| `copilot` | `copilot:query` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| `audit` | `audit:read` | ✓ | ✓ | ✓ | — | — | — | ✓ | ✓ | — |

Abbreviations: `SA` = `SUPER_ADMIN`, `CA` = `COMPANY_ADMIN`, `PM` = `PROCUREMENT_MANAGER`, `PE` = `PURCHASE_EXECUTIVE`, `DM` = `DEPARTMENT_MANAGER`, `WM` = `WAREHOUSE_MANAGER`, `FE` = `FINANCE_EXECUTIVE`, `MG` = `MANAGEMENT`, `SUP` = `SUPPLIER`.

---

## 4. Resource-Level & PostgreSQL RLS Scoping Rules

Permissions alone are not sufficient; ProcureFlow AI layers **three additional scoping boundaries**:

### 4.1 Tenant Boundary (`tenant_isolation_policy`)
- Every API request resolves `user.tenantId` from the verified JWT session (and only allows `x-tenant-id` / `tenantId` override when `user.isSuperAdmin === true`). Non-super-admin cross-tenant requests receive `403 FORBIDDEN_TENANT_ACCESS`.
- Inside `withTenantContext()`, PostgreSQL runs as `procureflow_app` with `FORCE ROW LEVEL SECURITY`, restricting queries on all 26 tenant-owned tables to `tenant_id = app_current_tenant_id()`.
- Tenants whose `status` is not `'ACTIVE'` block login and authenticated API calls for non-super-admins.

### 4.2 Department Scope (`assertDepartmentScope`)
- Enforced for `DEPARTMENT_MANAGER` users when `user.departmentId` is set:
  - **Requisitions, RFQs, RFQ Comparisons, Purchase Orders, Budgets, Approval Steps, and Analytics**: restricted to `department_id = user.departmentId`.
  - Attempting to read, edit, or act on another department's record returns `403 FORBIDDEN_RESOURCE_SCOPE`.

### 4.3 Supplier Self-Scope (`assertSupplierScope` + Restrictive RLS)
- Enforced for `SUPPLIER` users (who must have a non-null `user.supplierId`):
  - **Application Layer**: `assertSupplierScope(user, resourceSupplierId)` throws `403 FORBIDDEN_RESOURCE_SCOPE` if `resourceSupplierId !== user.supplierId`.
  - **Database RLS Layer** (`AS RESTRICTIVE` policies in `0002_rls_and_triggers.sql`):
    - `suppliers`: `id = app_current_supplier_id()`
    - `rfq_suppliers`: `supplier_id = app_current_supplier_id()`
    - `quotations`: `supplier_id = app_current_supplier_id()` (both `USING` and `WITH CHECK`)
    - `purchase_orders`: `supplier_id = app_current_supplier_id()`
    - `invoices`: `supplier_id = app_current_supplier_id()`
  - **Special Supplier Route Constraints**:
    - `GET /api/v1/rfqs/[id]/comparison`: explicitly returns `403 FORBIDDEN` to `SUPPLIER` users so competitors' quotes cannot be viewed.
    - `PATCH /api/v1/suppliers/[id]`: `SUPPLIER` users can only update self-service profile fields (`tradeName`, `email`, `phone`, `addresses`, `bankDetails`) via `supplierSelfUpdateSchema`; legal/tax/terms fields require `suppliers:manage`.
    - `POST /api/v1/purchase-orders/[id]/acknowledge`: accepts either `po:acknowledge` (`SUPPLIER`) or `po:manage` (internal buyer/admin).

### 4.4 Super Admin Boundary (`assertSuperAdmin`)
- `/api/v1/platform/tenants`, `/api/v1/platform/tenants/[id]`, and `/api/v1/platform/metrics` require `user.isSuperAdmin === true` AND `user.role === "SUPER_ADMIN"` AND `platform:manage`.
- Only `SUPER_ADMIN` can assign the `SUPER_ADMIN` role via `/api/v1/users/invite` or `/api/v1/users/[id]/role`.
- `audit_logs` RLS allows `SUPER_ADMIN` cross-tenant visibility while restricting all other roles to `tenant_id = app_current_tenant_id()`.
