# ProcureFlow AI — API Reference (`/api/v1`)

All REST endpoints are served under `/api/v1` via Next.js App Router route handlers.

---

## 1. Authentication, Headers & Request Conventions

### Authentication
- **Browser Cookie Auth**: `POST /api/v1/auth/login`, `POST /api/v1/auth/register`, and `POST /api/v1/auth/accept-invite` set an `HttpOnly`, `SameSite=Lax` cookie named `pf_session` (24-hour TTL; `Secure` when `NODE_ENV=production`).
- **Bearer Token Auth**: Login/register/accept-invite also return `data.token`, which can be sent via `Authorization: Bearer <jwt>`.
- **CSRF Protection**: Cookie-authenticated mutating requests (`POST`, `PATCH`, `PUT`, `DELETE`) verify `Origin` / `Referer` against the host and check `x-csrf-token` against the `pf_csrf` cookie if present.
- **Super Admin Tenant Context**: `SUPER_ADMIN` users may target a specific tenant using the `x-tenant-id: <uuid>` header or `?tenantId=<uuid>` query parameter.
- **Request Tracing**: Optional `x-request-id` header is echoed back in `meta.requestId` / `error.requestId` (otherwise auto-generated as `req_<uuid>`).

### Pagination & Search
List endpoints accept:
- `page` (integer, default `1`)
- `pageSize` (integer, default `20`, max `100`)
- `search` (optional string filter)

---

## 2. Standard Response Envelopes

### Success Envelope (`ok`)
```json
{
  "success": true,
  "data": {},
  "meta": {
    "requestId": "req_550e8400-e29b-41d4-a716-446655440000",
    "timestamp": "2026-12-06T04:15:00.000Z",
    "pagination": {
      "page": 1,
      "pageSize": 20,
      "total": 42
    }
  }
}
```
*(Note: `meta.pagination` is included only on paginated list responses. Binary download endpoints return `application/pdf` or `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` directly.)*

### Error Envelope (`fail`)
```json
{
  "success": false,
  "error": {
    "code": "FORBIDDEN_TENANT_ACCESS",
    "message": "Cross-tenant access is forbidden for your account.",
    "details": {},
    "requestId": "req_550e8400-e29b-41d4-a716-446655440000"
  }
}
```

---

## 3. Error Codes (`src/lib/contracts/enums.ts`)

| Error Code | Typical HTTP Status | Description |
| --- | :-: | --- |
| `UNAUTHORIZED` | `401` | Missing, invalid, or malformed credentials / JWT token |
| `SESSION_EXPIRED` | `401` | JWT session token expired (`JWTExpired`) |
| `FORBIDDEN` | `403` | Authenticated user lacks required RBAC permission or failed CSRF check |
| `FORBIDDEN_TENANT_ACCESS` | `403` | Attempted access to a different/inactive tenant or inactive membership |
| `FORBIDDEN_RESOURCE_SCOPE` | `403` | Department Manager or Supplier accessed a resource outside their scope |
| `VALIDATION_ERROR` | `400` | Zod schema validation failure, invalid UUID, or malformed JSON body |
| `INVALID_STATE_TRANSITION` | `400` | Entity status does not permit the requested lifecycle action |
| `NOT_FOUND` | `404` | Target entity does not exist in the current tenant |
| `DUPLICATE_DOCUMENT` | `409` | Unique constraint conflict (duplicate SKU, slug, supplier invoice, budget, etc.) |
| `BUDGET_EXCEEDED` | `400` / `409` | Requisition submission exceeds available department/category budget |
| `THREE_WAY_MATCH_DISCREPANCY` | `400` / `409` | Invoice has unresolved PO/GRN/Invoice quantity, price, tax, or GSTIN discrepancy |
| `INSUFFICIENT_STOCK` | `400` / `409` | Outbound stock movement (`TRANSFER_OUT`, `ADJUSTMENT_OUT`, `ISSUE`) would drop balance `< 0` |
| `RATE_LIMITED` | `429` | Sliding-window rate limit exceeded (`details.retryAfterSeconds`, `details.resetAt`) |
| `INTERNAL_ERROR` | `500` | Unexpected server error or missing production `SESSION_SECRET` |

---

## 4. Endpoints Reference

### 4.1 Health & Authentication
| Method | Path | Auth / Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/health` | Public | Runs `ensureMigrated()` and `SELECT 1`; returns `{ status: "healthy", service: "procureflow-ai", dbMode, timestamp }` |
| `POST` | `/api/v1/auth/register` | Public (Rate-limited) | Creates new tenant, `COMPANY_ADMIN` user, default `OPS` department, `WH-MAIN-01` warehouse, and issues session cookie + JWT |
| `POST` | `/api/v1/auth/login` | Public (Rate-limited) | Authenticates `email` + `password` (+ optional `tenantSlug`); sets `pf_session` cookie and returns `{ user, permissions, token }` |
| `POST` | `/api/v1/auth/logout` | Optional auth | Clears `pf_session` cookie and records `AUTH_LOGOUT` audit entry if authenticated |
| `GET` | `/api/v1/auth/me` | Authenticated (`requireAuth`) | Returns active `user` session context and `permissions` list |
| `POST` | `/api/v1/auth/accept-invite` | Public (Rate-limited) | Redeems `token` from `/api/v1/users/invite`, sets password, activates membership, and signs in |
| `POST` | `/api/v1/auth/forgot-password` | Public (Rate-limited) | Generates time-limited password reset token hash (1-hour TTL) |
| `POST` | `/api/v1/auth/reset-password` | Public (Rate-limited) | Validates reset `token` and updates user `passwordHash` |

### 4.2 Platform Administration (Super Admin Only)
| Method | Path | Auth / Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/platform/metrics` | `platform:manage` + `SUPER_ADMIN` | Cross-tenant counts (`tenants`, `users`, `memberships`, `procurement`, `recentTenants`) |
| `GET` | `/api/v1/platform/tenants` | `platform:manage` + `SUPER_ADMIN` | Paginated list of all tenants |
| `POST` | `/api/v1/platform/tenants` | `platform:manage` + `SUPER_ADMIN` | Provision a new tenant (optionally creating its `COMPANY_ADMIN`, `OPS` dept, and `WH-MAIN-01` warehouse) |
| `PATCH` | `/api/v1/platform/tenants/[id]` | `platform:manage` + `SUPER_ADMIN` | Update tenant `name`, `status` (`ACTIVE`/`SUSPENDED`/`TRIAL`), tax IDs, currency, or `settings` |

### 4.3 Organization Settings, Master Data & Users
| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/settings/company` | `settings:read` | Fetch current tenant profile and settings |
| `PATCH` | `/api/v1/settings/company` | `settings:write` | Update company `name`, `gstin`, `pan`, `currency`, `fiscalYearStartMonth`, `settings` |
| `GET` | `/api/v1/departments` | `settings:read` \| `requisitions:read` \| `users:read` | List tenant departments |
| `POST` | `/api/v1/departments` | `settings:write` | Create department (`code`, `name`, optional `managerUserId`) |
| `GET` | `/api/v1/budgets` | `settings:read` \| `requisitions:read` \| `analytics:read` | List budgets with computed `availableAmount` (dept-scoped for `DEPARTMENT_MANAGER`) |
| `POST` | `/api/v1/budgets` | `settings:write` | Allocate budget for `(departmentId, fiscalYear, categoryId?)` |
| `GET` | `/api/v1/warehouses` | `requisitions:read` | List tenant warehouses |
| `POST` | `/api/v1/warehouses` | `inventory:manage` | Create warehouse |
| `GET` | `/api/v1/categories` | `requisitions:read` | List product categories |
| `POST` | `/api/v1/categories` | `inventory:manage` | Create product category |
| `GET` | `/api/v1/products` | `requisitions:read` | List SKUs/products |
| `POST` | `/api/v1/products` | `inventory:manage` | Create product SKU (`sku`, `name`, `categoryId`, `unitOfMeasure`, `defaultTaxRate`, `standardUnitCost`, `reorderLevel`, `reorderQuantity`, `isBatchTracked`) |
| `GET` | `/api/v1/roles` | Authenticated | List all 9 system roles and their permission matrices |
| `GET` | `/api/v1/users` | `users:read` | List tenant members with roles, departments, and supplier links |
| `POST` | `/api/v1/users/invite` | `users:manage` | Invite user with `roleKey`, optional `departmentId`/`supplierId`, or direct initial `password` |
| `PATCH` | `/api/v1/users/[id]/role` | `users:manage` | Update member's `roleKey`, `departmentId`, `supplierId`, or `status` |

### 4.4 Purchase Requisitions & Approval Engine
| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/requisitions` | `requisitions:read` | Paginated list of PRs (dept-scoped for `DEPARTMENT_MANAGER`) |
| `POST` | `/api/v1/requisitions` | `requisitions:create` | Create `DRAFT` PR (`PR-YYYY-NNNN`) with line items and optional attachments |
| `GET` | `/api/v1/requisitions/[id]` | `requisitions:read` | Get PR header, items, approval steps, and documents |
| `PATCH` | `/api/v1/requisitions/[id]` | `requisitions:edit` | Edit `DRAFT` or `REVISION_REQUESTED` PR |
| `POST` | `/api/v1/requisitions/[id]/submit` | `requisitions:submit` | Validates budget, reserves `reserved_amount`, evaluates `approval_workflows`, creates pending `approval_steps` |
| `POST` | `/api/v1/requisitions/[id]/resubmit` | `requisitions:submit` | Resubmit `REVISION_REQUESTED` PR with updated items/budget check |
| `GET` | `/api/v1/approvals/inbox` | `approvals:read` | List pending/acted approval steps assigned to the user's role/department |
| `POST` | `/api/v1/approvals/[stepId]/decide` | `approvals:decide` | Submit decision (`APPROVED`, `REJECTED`, `REVISION_REQUESTED`) with comments |
| `GET` | `/api/v1/approvals/workflows` | `approvals:read` | List configured approval workflow rules |
| `POST` | `/api/v1/approvals/workflows` | `approvals:configure` | Create tiered approval workflow (`minAmount`, `maxAmount`, `stepsConfig`, `priority`) |
| `PATCH` | `/api/v1/approvals/workflows` | `approvals:configure` | Update existing approval workflow rule |

### 4.5 Suppliers, RFQs & Quotations
| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/suppliers` | `suppliers:read` | List suppliers (`SUPPLIER` role sees only their own record) |
| `POST` | `/api/v1/suppliers` | `suppliers:manage` | Create supplier record (`PENDING` verification by default) |
| `GET` | `/api/v1/suppliers/[id]` | `suppliers:read` | Get supplier profile and documents (supplier-scoped) |
| `PATCH` | `/api/v1/suppliers/[id]` | `suppliers:read` (self) / `suppliers:manage` | Self-service profile update for `SUPPLIER`, or full update for buyer/admin |
| `GET` | `/api/v1/suppliers/[id]/documents` | `suppliers:read` | List supplier compliance documents |
| `POST` | `/api/v1/suppliers/[id]/documents` | `suppliers:manage` \| `suppliers:verify` | Attach compliance document (`document_records` + `supplier_documents`) |
| `POST` | `/api/v1/suppliers/[id]/verify` | `suppliers:verify` | Set verification status to `VERIFIED`, `REJECTED`, or `SUSPENDED` |
| `GET` | `/api/v1/rfqs` | `rfqs:read` | List RFQs (`SUPPLIER` sees only invited published/active RFQs) |
| `POST` | `/api/v1/rfqs` | `rfqs:manage` | Create `DRAFT` RFQ (`RFQ-YYYY-NNNN`) from an `APPROVED` requisition |
| `GET` | `/api/v1/rfqs/[id]` | `rfqs:read` | Get RFQ details, invited suppliers, and requisition lines |
| `POST` | `/api/v1/rfqs/[id]/publish` | `rfqs:manage` | Transition RFQ to `PUBLISHED`, invite verified suppliers (`rfq_suppliers`), notify portal users |
| `GET` | `/api/v1/rfqs/[id]/quotations` | `quotations:read` \| `quotations:compare` \| `rfqs:manage` | List quotations for an RFQ (supplier-scoped for `SUPPLIER`) |
| `POST` | `/api/v1/rfqs/[id]/quotations` | `quotations:submit` \| `quotations:compare` \| `rfqs:manage` | Submit supplier quotation (`QT-YYYY-NNNN`) with unit prices, tax, freight, lead days, payment terms |
| `GET` | `/api/v1/rfqs/[id]/comparison` | `quotations:compare` \| `quotations:read` (non-supplier) | Weighted comparison matrix (`50%` landed cost, `20%` lead time, `20%` supplier score, `10%` warranty/terms) |
| `POST` | `/api/v1/rfqs/[id]/award` | `quotations:award` | Award winning quotation (`AWARDED`), mark competing quotes `REJECTED` |
| `GET` | `/api/v1/quotations` | `quotations:read` | Paginated global quotations list (supplier-scoped for `SUPPLIER`) |

### 4.6 Purchase Orders (POs)
| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/purchase-orders` | `po:read` | List POs (supplier-scoped for `SUPPLIER`, dept-scoped for `DEPARTMENT_MANAGER`) |
| `POST` | `/api/v1/purchase-orders` | `po:manage` | Create PO (`PO-YYYY-NNNN`, Rev `1`) from `AWARDED` quotation or `APPROVED` requisition |
| `GET` | `/api/v1/purchase-orders/[id]` | `po:read` | Get PO header, items, and linked GRNs/invoices |
| `POST` | `/api/v1/purchase-orders/[id]/approve` | `po:approve` | Approve `DRAFT` / `PENDING_APPROVAL` PO |
| `POST` | `/api/v1/purchase-orders/[id]/issue` | `po:manage` | Issue `APPROVED` PO (`ISSUED`) and notify supplier |
| `POST` | `/api/v1/purchase-orders/[id]/acknowledge` | `po:acknowledge` \| `po:manage` | Supplier/buyer acknowledges `ISSUED` PO (`ACKNOWLEDGED`), optionally updating `expectedDeliveryDate` |
| `POST` | `/api/v1/purchase-orders/[id]/revise` | `po:manage` | Create incremented PO revision (`revisionNumber + 1`, linked via `parent_po_id`) |
| `GET` | `/api/v1/purchase-orders/[id]/pdf` | `po:read` | Download printable PO PDF generated via `pdfkit` |

### 4.7 Goods Receipts (GRNs) & Inventory Ledger
| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/grns` | `grn:read` | List GRNs (`SUPPLIER` sees GRNs for their POs) |
| `POST` | `/api/v1/grns` | `grn:manage` | Create `DRAFT` GRN (`GRN-YYYY-NNNN`) against `ISSUED` / `ACKNOWLEDGED` / `PARTIALLY_RECEIVED` PO |
| `GET` | `/api/v1/grns/[id]` | `grn:read` | Get GRN header and inspection quantities (`received`, `accepted`, `damaged`, `rejected`, `batchNumber`) |
| `POST` | `/api/v1/grns/[id]/post` | `grn:post` | Posts GRN, updates `po_items.quantity_received` & PO status, writes `GRN_RECEIPT` rows to `stock_movements` |
| `GET` | `/api/v1/inventory/balances` | `inventory:read` | Aggregated on-hand quantities and valuations by warehouse, product, and batch |
| `GET` | `/api/v1/inventory/ledger` | `inventory:read` | Paginated immutable `stock_movements` ledger |
| `GET` | `/api/v1/inventory/reorder-alerts` | `inventory:read` | Products where total stock is at or below `reorder_level` |
| `POST` | `/api/v1/inventory/transfers` | `inventory:manage` | Inter-warehouse transfer (`TRANSFER_OUT` + `TRANSFER_IN` paired movements; checks `INSUFFICIENT_STOCK`) |
| `POST` | `/api/v1/inventory/adjustments` | `inventory:manage` | Controlled stock adjustment (`ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, `ISSUE` with mandatory reason) |

### 4.8 Invoices & Three-Way Matching
| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/invoices` | `invoices:read` | List invoices (supplier-scoped for `SUPPLIER`) |
| `POST` | `/api/v1/invoices` | `invoices:manage` | Create invoice (`INV-YYYY-NNNN`) linked to PO and supplier |
| `POST` | `/api/v1/invoices/ocr-extract` | `invoices:manage` | Extract invoice number, GSTIN, dates, totals, and lines from JSON/text/multipart upload with confidence scores |
| `GET` | `/api/v1/invoices/[id]` | `invoices:read` | Get invoice header, line items, and `invoice_matches` results |
| `POST` | `/api/v1/invoices/[id]/match` | `invoices:match` | Execute deterministic 3-way match (PO vs Posted GRNs vs Invoice); sets `MATCHED` or `DISCREPANCY_FLAGGED` |
| `POST` | `/api/v1/invoices/[id]/approve` | `invoices:approve` | Finance-approve matched invoice (`FINANCE_APPROVED`; converts reserved budget to `spent_amount`) |
| `POST` | `/api/v1/invoices/[id]/reject` | `invoices:approve` | Reject invoice (`REJECTED`) with reason |
| `POST` | `/api/v1/invoices/[id]/erp-handoff` | `invoices:handoff` | Mark `FINANCE_APPROVED` invoice as `HANDED_OFF` (`paymentStatus: HANDED_OFF`) with `erpHandoffRef` |

### 4.9 Analytics, AI Copilot, Notifications & Audit Logs
| Method | Path | Permission | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/v1/analytics/overview` | `analytics:read` | Spend by month, category, department, supplier rankings, budget utilization, PO cycle & match KPIs |
| `GET` | `/api/v1/analytics/export/excel` | `analytics:export` | Download `.xlsx` procurement report (`exceljs`) |
| `GET` | `/api/v1/analytics/export/pdf` | `analytics:export` | Download `.pdf` procurement report (`pdfkit`) |
| `POST` | `/api/v1/copilot/query` | `copilot:query` | Read-only natural-language procurement analytics query (`canExecuteActions: false`) |
| `GET` | `/api/v1/notifications` | Authenticated (`null` perm) | List current user's notifications (`?unreadOnly=true&limit=30`) + `unreadCount` |
| `PATCH` | `/api/v1/notifications` | Authenticated (`null` perm) | Mark notification `ids` or `markAllRead: true` as read |
| `GET` | `/api/v1/audit-logs` | `audit:read` | Query immutable `audit_logs` with `entityType`, `action`, `actorUserId`, `entityId`, and `search` filters |
