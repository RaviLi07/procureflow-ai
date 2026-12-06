# ProcureFlow AI — Business Client Onboarding & Pilot Walkthrough

Welcome to **ProcureFlow AI**. This guide walks business stakeholders and pilot teams through the pre-seeded demonstration organizations (**AlphaCorp** and **BetaIndustries**) and a complete **18-step end-to-end procurement walkthrough** from Requisition to ERP Handoff.

---

## 1. Seeded Pilot Organizations & Credentials

When the database is seeded (`npm run db:seed`), two completely isolated organizations are provisioned. All seeded accounts share the demo password:

> **Demo Password (all seeded accounts):** `ProcureFlow@2026!`

### Organization 1: `AlphaCorp Manufacturing Pvt Ltd` (`slug: alphacorp`)
- **Tax IDs / Currency:** GSTIN `27AABCA1234F1Z5`, PAN `AABCA1234F`, Currency `INR`
- **Departments & FY2026-27 Budgets:**
  - `OPS` — Operations & Production (`₹5,000,000.00`)
  - `IT` — IT & Infrastructure (`₹2,500,000.00`)
- **Warehouses:** `WH-MUM-01` (Mumbai Central Plant Warehouse), `WH-PUN-02` (Pune Assembly Depot)
- **Catalog SKUs:**
  - `ALP-STL-001` — Industrial Steel Sheet 304 Grade (`SHEET`, `₹4,500.00`, reorder `25/100`, batch-tracked)
  - `ALP-LAP-002` — Enterprise Workstation Laptop 16GB (`UNIT`, `₹72,000.00`, reorder `5/10`)
  - `ALP-BRG-003` — Precision CNC Ball Bearing SKF-6205 (`BOX`, `₹1,200.00`, reorder `15/50`, batch-tracked)
- **Verified Suppliers:**
  - `SUP-ALP-001` — Apex Metals & Alloys Pvt Ltd (`30` days terms, score `92.5`)
  - `SUP-ALP-002` — Zenith Industrial & Tech Supplies LLP (`45` days terms, score `87.0`)
- **Approval Workflows:**
  - *Standard Department Approval (Up to 2L)*: `₹0 – ₹200,000` -> `DEPARTMENT_MANAGER`
  - *High Value Multi-Tier Approval (> 2L)*: `> ₹200,000` -> `DEPARTMENT_MANAGER` -> `PROCUREMENT_MANAGER` -> `FINANCE_EXECUTIVE`

| Email | Role | Scope / Notes |
| --- | --- | --- |
| `superadmin@procureflow.ai` | `SUPER_ADMIN` | Platform Super Admin (cross-tenant console at `/platform`) |
| `admin@alphacorp.demo` | `COMPANY_ADMIN` | Aarav Mehta — Full AlphaCorp configuration & administration |
| `procurement@alphacorp.demo` | `PROCUREMENT_MANAGER` | Priya Sharma — RFQ awards, PO approvals, supplier verification |
| `buyer@alphacorp.demo` | `PURCHASE_EXECUTIVE` | Rohan Verma — Requisitions, RFQs, comparison, PO execution |
| `deptmgr@alphacorp.demo` | `DEPARTMENT_MANAGER` | Neha Kapoor — Scoped to `OPS` department |
| `warehouse@alphacorp.demo` | `WAREHOUSE_MANAGER` | Vikram Nair — GRN posting, stock ledger, transfers |
| `finance@alphacorp.demo` | `FINANCE_EXECUTIVE` | Ananya Iyer — High-value approvals, 3-way match, ERP handoff |
| `management@alphacorp.demo` | `MANAGEMENT` | Sanjay Kulkarni — Executive read-only KPIs, exports, Copilot |
| `supplier1@alphacorp.demo` | `SUPPLIER` | Apex Metals Portal User (scoped to `SUP-ALP-001`) |
| `supplier2@alphacorp.demo` | `SUPPLIER` | Zenith Supplies Portal User (scoped to `SUP-ALP-002`) |

### Organization 2: `BetaIndustries Retail Ltd` (`slug: betaindustries`)
Used to verify strict multi-tenant RLS isolation (`RET` department with `₹1,500,000` budget, `WH-BLR-01` Bengaluru Fulfillment Hub, SKU `BETA-BOX-001`, supplier `SUP-BETA-001` Southern Packagers Pvt Ltd).

| Email | Role | Scope / Notes |
| --- | --- | --- |
| `admin@betaindustries.demo` | `COMPANY_ADMIN` | Karthik Rao (Beta Admin) |
| `buyer@betaindustries.demo` | `PURCHASE_EXECUTIVE` | Divya Menon (Beta Buyer) |
| `supplier@betaindustries.demo` | `SUPPLIER` | Southern Packagers Portal (scoped to `SUP-BETA-001`) |

---

## 2. The 18-Step End-to-End Procurement Pilot Walkthrough

Follow these 18 steps in `AlphaCorp` to experience the full Procure-to-Pay and Inventory lifecycle:

1. **Authenticate as Purchase Executive (`/login`)**
   - Sign in as `buyer@alphacorp.demo` / `ProcureFlow@2026!` (`POST /api/v1/auth/login`).
2. **Verify Budgets, Warehouses & SKUs (`/settings`, `/inventory`)**
   - Confirm `OPS` budget (`₹5,000,000` available), `WH-MUM-01` warehouse, and SKU `ALP-STL-001` (`GET /api/v1/budgets`, `GET /api/v1/products`).
3. **Create a Purchase Requisition Draft (`/requisitions`)**
   - Create a PR for `60` units of `ALP-STL-001` (`60 × ₹4,500 = ₹270,000` — intentionally above `₹200,000` to trigger the 3-tier workflow) (`POST /api/v1/requisitions`).
4. **Submit Requisition & Reserve Budget (`/requisitions`)**
   - Click **Submit** (`POST /api/v1/requisitions/[id]/submit`).
   - Verify PR status changes to `PENDING_APPROVAL`, `reservedAmount` increases by `₹270,000`, and 3 `approval_steps` are generated.
5. **Execute Multi-Tier Approvals (`/approvals`)**
   - Approve Step 1 as `deptmgr@alphacorp.demo` (`DEPARTMENT_MANAGER`), Step 2 as `procurement@alphacorp.demo` (`PROCUREMENT_MANAGER`), and Step 3 as `finance@alphacorp.demo` (`FINANCE_EXECUTIVE`) (`POST /api/v1/approvals/[stepId]/decide`).
   - PR status transitions to `APPROVED`.
6. **Create RFQ Draft from Approved PR (`/rfqs`)**
   - Sign in as `buyer@alphacorp.demo` and create an RFQ linked to the approved PR with a future submission deadline (`POST /api/v1/rfqs`).
7. **Publish RFQ & Invite Verified Suppliers (`/rfqs`)**
   - Publish the RFQ inviting both `SUP-ALP-001` (Apex Metals) and `SUP-ALP-002` (Zenith Supplies) (`POST /api/v1/rfqs/[id]/publish`).
8. **Submit Competing Quotes via Supplier Portal (`/supplier-portal`)**
   - Sign in as `supplier1@alphacorp.demo` and submit a quotation (`QT-YYYY-0001`, e.g., `₹4,350/unit`, `7` days lead time, `12` months warranty).
   - Sign in as `supplier2@alphacorp.demo` and submit a competing quotation (`QT-YYYY-0002`, e.g., `₹4,480/unit`, `10` days lead time, `6` months warranty) (`POST /api/v1/rfqs/[id]/quotations`).
   - Confirm neither supplier can access `/api/v1/rfqs/[id]/comparison` (`403 FORBIDDEN`).
9. **Review Weighted Quotation Comparison Matrix (`/rfqs`)**
   - Sign in as `procurement@alphacorp.demo` and open the RFQ Comparison view (`GET /api/v1/rfqs/[id]/comparison`).
   - Inspect weighted scores across Landed Cost (`50%`), Delivery Lead Time (`20%`), Supplier Performance (`20%`), and Warranty & Terms (`10%`).
10. **Award Winning Quotation (`/rfqs`)**
    - Award `QT-YYYY-0001` (`POST /api/v1/rfqs/[id]/award`). Competing quotes automatically transition to `REJECTED`.
11. **Generate & Approve Purchase Order (`/purchase-orders`)**
    - Create the PO from the awarded quotation (`POST /api/v1/purchase-orders`), then approve it as `procurement@alphacorp.demo` (`POST /api/v1/purchase-orders/[id]/approve`).
12. **Issue Purchase Order & Download Printable PDF (`/purchase-orders`)**
    - Issue the PO (`POST /api/v1/purchase-orders/[id]/issue`) and download the generated PDF (`GET /api/v1/purchase-orders/[id]/pdf`).
13. **Supplier PO Acknowledgment (`/supplier-portal`)**
    - Sign in as `supplier1@alphacorp.demo` and acknowledge the issued PO with an updated `expectedDeliveryDate` (`POST /api/v1/purchase-orders/[id]/acknowledge`).
14. **Create & Post Goods Receipt Note (`/grns`)**
    - Sign in as `warehouse@alphacorp.demo` (`WAREHOUSE_MANAGER`).
    - Create a GRN against the acknowledged PO for `WH-MUM-01` with `quantityReceived: 60`, `quantityAccepted: 60`, `batchNumber: "BATCH-STL-2026-01"` (`POST /api/v1/grns`), then **Post** it (`POST /api/v1/grns/[id]/post`).
    - PO status transitions to `RECEIVED`.
15. **Verify Immutable Stock Ledger, Transfers & Reorder Alerts (`/inventory`)**
    - Check `/inventory` balances (`60` units on hand for `ALP-STL-001` in `WH-MUM-01`) and verify the immutable `GRN_RECEIPT` entry in the ledger (`GET /api/v1/inventory/balances`, `GET /api/v1/inventory/ledger`).
    - Optionally transfer `10` units to `WH-PUN-02` (`POST /api/v1/inventory/transfers`) and check low-stock alerts (`GET /api/v1/inventory/reorder-alerts`).
16. **Upload Supplier Invoice & Run OCR Extraction (`/invoices`)**
    - Sign in as `finance@alphacorp.demo` (`FINANCE_EXECUTIVE`).
    - Run OCR extraction on the supplier invoice text/file (`POST /api/v1/invoices/ocr-extract`) and save the invoice linked to the PO and `SUP-ALP-001` (`POST /api/v1/invoices`).
17. **Execute Three-Way Match, Finance Approval & ERP Handoff (`/invoices`)**
    - Run `POST /api/v1/invoices/[id]/match` to compare PO vs Posted GRNs vs Invoice.
    - When status becomes `MATCHED`, execute Finance Approval (`POST /api/v1/invoices/[id]/approve`) — verifying budget `reservedAmount` converts to `spentAmount` — and trigger ERP Handoff (`POST /api/v1/invoices/[id]/erp-handoff`).
18. **Executive Analytics, AI Copilot, Audit Trail & Tenant Isolation (`/analytics`, `/copilot`, `/audit-logs`)**
    - Sign in as `management@alphacorp.demo` to review spend KPIs and download Excel/PDF reports (`GET /api/v1/analytics/overview`, `/export/excel`, `/export/pdf`).
    - Query the AI Copilot (`POST /api/v1/copilot/query`, e.g. *"Show monthly procurement expenses"* or *"Which suppliers have the highest performance score?"*).
    - Inspect the immutable `audit_logs` trail (`GET /api/v1/audit-logs`).
    - **Tenant Isolation Check:** Sign in as `admin@betaindustries.demo` (`BetaIndustries`) and confirm zero AlphaCorp PRs, POs, suppliers, stock movements, or invoices are visible.
