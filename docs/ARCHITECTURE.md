# ProcureFlow AI — System Architecture

ProcureFlow AI is a multi-tenant, enterprise procurement, inventory, and accounts-payable control platform built on **Next.js 15 (App Router)**, **TypeScript 5**, **Drizzle ORM**, and **PostgreSQL 16** (with embedded **PGlite** support for zero-infrastructure local and CI execution).

---

## 1. High-Level System Architecture

```mermaid
flowchart TB
  subgraph Clients["Client Surfaces"]
    Browser["Enterprise Web Portal\n(Next.js App Router + React 19)"]
    SupplierUI["Supplier Portal\n(/supplier-portal)"]
    ApiClient["External API / ERP Consumers"]
  end

  subgraph Edge["HTTP & Security Layer (Next.js Route Handlers)"]
    RateLimit["Sliding-Window Rate Limiter\n(src/server/auth/rate-limit.ts)"]
    AuthGuard["JWT Auth + CSRF Verification\n(pf_session / Bearer + pf_csrf)"]
    RBAC["RBAC Permission Guard\n(9 Roles x 39 Permissions)"]
  end

  subgraph Domain["Domain Services (src/server/modules)"]
    ReqSvc["Requisitions & Approvals\n(Budget Reserve & Multi-Tier Routing)"]
    RfqSvc["RFQs, Quotations & Weighted Comparison\n(50% Cost / 20% Lead / 20% Perf / 10% Terms)"]
    PoSvc["Purchase Orders & Revisions\n(PDF Generation via pdfkit)"]
    GrnInvSvc["GRN Posting & Stock Ledger\n(Batch Tracking & Reorder Alerts)"]
    MatchSvc["Invoice OCR & 3-Way Match Engine\n(PO vs Posted GRNs vs Invoice)"]
    AnalyticsSvc["Analytics & Exports\n(ExcelJS + PDFKit)"]
    CopilotSvc["AI Procurement Copilot\n(Read-Only RBAC-Scoped Query Engine)"]
    AuditSvc["Audit & Notification Services"]
  end

  subgraph Database["Database & Isolation Layer (src/server/db)"]
    DualDriver["Dual-Mode DB Client\n(DB_MODE=postgres | pglite)"]
    TenantCtx["withTenantContext()\nSET LOCAL ROLE procureflow_app\nset_config(tenant_id, role, supplier_id)"]
    PG[("PostgreSQL 16 / PGlite\n31 Tables + Force RLS + Immutable Triggers")]
  end

  Browser --> RateLimit
  SupplierUI --> RateLimit
  ApiClient --> RateLimit
  RateLimit --> AuthGuard --> RBAC --> Domain
  Domain --> DualDriver --> TenantCtx --> PG
```

---

## 2. End-to-End Procurement Lifecycle Workflow

```mermaid
flowchart LR
  PR["1. Requisition (PR)\nDRAFT -> SUBMITTED"] --> Budget["2. Budget Check &\nReserved Amount Lock"]
  Budget --> Approve["3. Multi-Tier Approvals\nDept Mgr -> Proc Mgr -> Finance"]
  Approve --> RFQ["4. RFQ Published\nVerified Suppliers Invited"]
  RFQ --> Quotes["5. Supplier Portal Quotes\nTotal Landed Cost Calculated"]
  Quotes --> Compare["6. Weighted Comparison &\nQuotation Award"]
  Compare --> PO["7. Purchase Order (PO)\nDRAFT -> APPROVED -> ISSUED"]
  PO --> Ack["8. Supplier PO\nAcknowledgment"]
  Ack --> GRN["9. Goods Receipt (GRN)\nAccepted / Damaged / Rejected"]
  GRN --> Stock["10. Immutable Stock Ledger\nGRN_RECEIPT + Valuation"]
  Stock --> Invoice["11. Invoice Upload & OCR\nLine & GSTIN Extraction"]
  Invoice --> Match["12. 3-Way Match Engine\nPO vs Posted GRNs vs Invoice"]
  Match --> Handoff["13. Finance Approval &\nERP Handoff"]
```

---

## 3. Technology Stack & Key Design Decisions

| Layer | Implementation | Source Reference |
| --- | --- | --- |
| **Frontend & API** | Next.js `15.2.4`, React `19.0.0`, Tailwind CSS `4.0.9`, Lucide icons | [package.json](../package.json) |
| **Validation & Contracts** | Zod `3.24.2` request schemas, standardized `ok()` / `fail()` envelopes | [response.ts](../src/server/http/response.ts) |
| **Financial Precision** | `decimal.js` (`NUMERIC(18,4)` money, `NUMERIC(14,4)` quantities) — no IEEE-754 float drift | [decimal.ts](../src/lib/decimal.ts) |
| **Database ORM & Driver** | Drizzle ORM `0.39.3` with `pg` (PostgreSQL 16) and `@electric-sql/pglite` | [client.ts](../src/server/db/client.ts) |
| **Authentication & CSRF** | HS256 JWT (`jose`) in `pf_session` HTTP-only cookie or `Authorization: Bearer`; Origin/Referer + `x-csrf-token` / `pf_csrf` check | [session.ts](../src/server/auth/session.ts) |
| **Document Generation** | `pdfkit` for Purchase Order & Analytics PDFs; `exceljs` for Excel exports | [next.config.ts](../next.config.ts) |

---

## 4. Multi-Tenant Row Level Security (RLS) Architecture

ProcureFlow AI enforces tenant isolation inside the database engine itself rather than relying solely on application `WHERE` clauses. Migration `0002_rls_and_triggers.sql` configures defense-in-depth isolation:

1. **Restricted Non-Superuser Runtime Role (`procureflow_app`)**
   - Created with `NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE`.
   - Granted `SELECT, INSERT, UPDATE, DELETE` on `public` tables and `EXECUTE` on `app_next_doc_number()`.
2. **Transaction-Local Session Context (`withTenantContext`)**
   - Every tenant-scoped API route runs inside `withAuthorizedTenant()` -> `withTenantContext()` in [client.ts](../src/server/db/client.ts).
   - Inside a database transaction, the server executes:
     - `SET LOCAL ROLE procureflow_app`
     - `set_config('app.current_tenant_id', ctx.tenantId, true)`
     - `set_config('app.current_role', ctx.role, true)`
     - `set_config('app.current_supplier_id', ctx.supplierId ?? '', true)`
   - Because `SET LOCAL` and `set_config(..., true)` are transaction-scoped, pooled connections cannot leak tenant state across requests.
3. **Forced Row Level Security (`ENABLE` + `FORCE ROW LEVEL SECURITY`)**
   - Applied across **26 tenant-owned tables** (`departments`, `product_categories`, `products`, `warehouses`, `suppliers`, `memberships`, `document_records`, `supplier_documents`, `budgets`, `approval_workflows`, `requisitions`, `requisition_items`, `approval_steps`, `rfqs`, `rfq_suppliers`, `quotations`, `quotation_items`, `purchase_orders`, `po_items`, `goods_receipts`, `goods_receipt_items`, `stock_movements`, `invoices`, `invoice_items`, `invoice_matches`, `notifications`) via `tenant_isolation_policy`:
     `USING (tenant_id = app_current_tenant_id()) WITH CHECK (tenant_id = app_current_tenant_id())`.
   - `audit_logs` uses `audit_logs_tenant_policy`, allowing `app_current_role() = 'SUPER_ADMIN'` or matching `tenant_id = app_current_tenant_id()`.
4. **Restrictive Supplier Self-Scoping Policies**
   - Five restrictive RLS policies (`AS RESTRICTIVE`) ensure `SUPPLIER` users can only read/write rows bound to `app_current_supplier_id()` on `suppliers`, `rfq_suppliers`, `quotations`, `purchase_orders`, and `invoices`.
5. **Collision-Free Sequential Document Numbering**
   - `app_next_doc_number(p_tenant_id, p_prefix, p_table, p_column)` runs as `SECURITY DEFINER` with `pg_advisory_xact_lock(...)` and validates `app_current_tenant_id() = p_tenant_id`.
   - This prevents restrictive supplier RLS policies (for example on `quotations`) from hiding existing sequence numbers and causing duplicate key collisions (`QT-YYYY-NNNN`), while generating `PR-`, `RFQ-`, `QT-`, `PO-`, `GRN-`, and `INV-` identifiers safely.

---

## 5. Immutable Append-Only Ledger Design

Two core compliance tables are strictly **append-only** at the PostgreSQL trigger level in [0002_rls_and_triggers.sql](../src/server/db/migrations/0002_rls_and_triggers.sql):

- `stock_movements` (`trg_stock_movements_immutable`)
- `audit_logs` (`trg_audit_logs_immutable`)

Both tables attach `BEFORE UPDATE OR DELETE` triggers executing `prevent_ledger_mutation()`, which raises an exception (`Ledger table % is append-only; UPDATE and DELETE are forbidden`). Inventory corrections or reversals must therefore be posted as compensating entries (`ADJUSTMENT_IN`, `ADJUSTMENT_OUT`, `TRANSFER_OUT`, `TRANSFER_IN`, `ISSUE`), preserving a complete, tamper-evident valuation and quantity trail with `balance_after >= 0`.

---

## 6. Security & AI Copilot Isolation

- **Password Security & Token Hashing**: Passwords use cryptographic hashing (`src/server/auth/password.ts`); invite and password-reset tokens are stored as hashes (`invite_token_hash`, `reset_token_hash`).
- **Sliding-Window Rate Limiting**: `assertRateLimit()` protects auth endpoints (`login`, `register`, `accept-invite`, `forgot-password`, `reset-password`) by client IP and email.
- **Security Headers**: Configured in [next.config.ts](../next.config.ts) (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `poweredByHeader: false`).
- **AI Copilot Guardrails**: [copilot.service.ts](../src/server/modules/copilot/copilot.service.ts) enforces `canExecuteActions: false`, blocks prompt-injection / policy-bypass attempts (`SECURITY_BLOCKED`), respects department and permission scopes (`restrictedDomains`), and executes deterministic RBAC-scoped queries inside `withAuthorizedTenant`.
