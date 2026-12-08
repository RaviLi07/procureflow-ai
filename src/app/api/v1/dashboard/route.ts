import { and, desc, eq } from "drizzle-orm";
import { dec, sumMoney } from "@/lib/decimal";
import { hasPermission } from "@/lib/contracts/rbac";
import { withAuthorizedTenant } from "@/server/auth/guard";
import {
  approvalSteps,
  auditLogs,
  budgets,
  departments,
  goodsReceipts,
  invoices,
  purchaseOrders,
  quotations,
  requisitions,
  rfqs,
  rfqSuppliers,
  suppliers,
} from "@/server/db/schema";
import { fail, getRequestId, ok } from "@/server/http/response";
import { getReorderAlerts, getStockBalances } from "@/server/modules/inventory/inventory.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, null, async ({ user, tx }) => {
      // 1. SUPPLIER DASHBOARD — Strictly supplier-scoped analytics, RFQs to quote, POs & Invoices
      if (user.role === "SUPPLIER") {
        const supplierId = user.supplierId;
        if (!supplierId) {
          return ok(
            {
              mode: "SUPPLIER",
              supplier: null,
              metrics: {
                performanceScore: "0",
                onTimeDeliveryRate: "0",
                qualityRating: "0",
                openRfqsCount: 0,
                submittedQuotesCount: 0,
                activeOrdersCount: 0,
                pendingAckCount: 0,
                invoicesCount: 0,
                totalOrderValue: "0.0000",
              },
              openRfqs: [],
              activeOrders: [],
              recentInvoices: [],
            },
            { requestId }
          );
        }

        const [sup] = await tx
          .select()
          .from(suppliers)
          .where(and(eq(suppliers.tenantId, user.tenantId), eq(suppliers.id, supplierId)));

        const invitedRfqs = await tx
          .select({
            id: rfqs.id,
            rfqNumber: rfqs.rfqNumber,
            title: rfqs.title,
            status: rfqs.status,
            submissionDeadline: rfqs.submissionDeadline,
            responseStatus: rfqSuppliers.responseStatus,
            invitedAt: rfqSuppliers.invitedAt,
          })
          .from(rfqSuppliers)
          .innerJoin(rfqs, eq(rfqSuppliers.rfqId, rfqs.id))
          .where(
            and(
              eq(rfqSuppliers.tenantId, user.tenantId),
              eq(rfqSuppliers.supplierId, supplierId)
            )
          )
          .orderBy(desc(rfqs.submissionDeadline));

        const ownQuotes = await tx
          .select({
            id: quotations.id,
            quoteNumber: quotations.quoteNumber,
            rfqId: quotations.rfqId,
            totalLandedCost: quotations.totalLandedCost,
            status: quotations.status,
            submittedAt: quotations.submittedAt,
          })
          .from(quotations)
          .where(
            and(eq(quotations.tenantId, user.tenantId), eq(quotations.supplierId, supplierId))
          )
          .orderBy(desc(quotations.submittedAt));

        const ownPos = await tx
          .select({
            id: purchaseOrders.id,
            poNumber: purchaseOrders.poNumber,
            status: purchaseOrders.status,
            totalAmount: purchaseOrders.totalAmount,
            currency: purchaseOrders.currency,
            expectedDeliveryDate: purchaseOrders.expectedDeliveryDate,
          })
          .from(purchaseOrders)
          .where(
            and(
              eq(purchaseOrders.tenantId, user.tenantId),
              eq(purchaseOrders.supplierId, supplierId)
            )
          )
          .orderBy(desc(purchaseOrders.createdAt));

        const ownInvoices = await tx
          .select({
            id: invoices.id,
            internalInvoiceNumber: invoices.internalInvoiceNumber,
            supplierInvoiceNumber: invoices.supplierInvoiceNumber,
            totalAmount: invoices.totalAmount,
            status: invoices.status,
            paymentStatus: invoices.paymentStatus,
            dueDate: invoices.dueDate,
          })
          .from(invoices)
          .where(and(eq(invoices.tenantId, user.tenantId), eq(invoices.supplierId, supplierId)))
          .orderBy(desc(invoices.createdAt))
          .limit(6);

        const openRfqs = invitedRfqs.filter(
          (r) =>
            (r.status === "PUBLISHED" || r.status === "EVALUATION") &&
            r.responseStatus !== "QUOTED"
        );
        const pendingAckOrders = ownPos.filter((p) => p.status === "ISSUED");
        const activeOrders = ownPos.filter(
          (p) => !["CLOSED", "CANCELLED"].includes(p.status)
        );
        const totalOrderValue = sumMoney(ownPos.map((p) => p.totalAmount));

        return ok(
          {
            mode: "SUPPLIER",
            supplier: sup
              ? {
                  id: sup.id,
                  supplierCode: sup.supplierCode,
                  legalName: sup.legalName,
                  verificationStatus: sup.verificationStatus,
                  performanceScore: sup.performanceScore,
                  onTimeDeliveryRate: sup.onTimeDeliveryRate,
                  qualityRating: sup.qualityRating,
                }
              : null,
            metrics: {
              performanceScore: sup?.performanceScore ?? "0",
              onTimeDeliveryRate: sup?.onTimeDeliveryRate ?? "0",
              qualityRating: sup?.qualityRating ?? "0",
              openRfqsCount: openRfqs.length,
              submittedQuotesCount: ownQuotes.length,
              activeOrdersCount: activeOrders.length,
              pendingAckCount: pendingAckOrders.length,
              invoicesCount: ownInvoices.length,
              totalOrderValue,
            },
            openRfqs: openRfqs.slice(0, 6),
            allInvitedRfqs: invitedRfqs.slice(0, 6),
            activeOrders: activeOrders.slice(0, 6),
            recentInvoices: ownInvoices,
          },
          { requestId }
        );
      }

      // 2. INTERNAL ROLES — Single-transaction aggregated payload
      const deptFilter =
        user.role === "DEPARTMENT_MANAGER" && user.departmentId
          ? and(
              eq(departments.tenantId, user.tenantId),
              eq(departments.id, user.departmentId)
            )
          : eq(departments.tenantId, user.tenantId);

      const deptRows = await tx
        .select({ id: departments.id, code: departments.code, name: departments.name })
        .from(departments)
        .where(deptFilter);

      const budgetFilter =
        user.role === "DEPARTMENT_MANAGER" && user.departmentId
          ? and(eq(budgets.tenantId, user.tenantId), eq(budgets.departmentId, user.departmentId))
          : eq(budgets.tenantId, user.tenantId);

      const budgetRows = await tx.select().from(budgets).where(budgetFilter);

      const prRows = await tx
        .select({
          id: requisitions.id,
          prNumber: requisitions.prNumber,
          title: requisitions.title,
          status: requisitions.status,
          estimatedTotal: requisitions.estimatedTotal,
          departmentId: requisitions.departmentId,
          requesterId: requisitions.requesterId,
          requiredDeliveryDate: requisitions.requiredDeliveryDate,
          createdAt: requisitions.createdAt,
        })
        .from(requisitions)
        .where(
          user.role === "DEPARTMENT_MANAGER" && user.departmentId
            ? and(
                eq(requisitions.tenantId, user.tenantId),
                eq(requisitions.departmentId, user.departmentId)
              )
            : eq(requisitions.tenantId, user.tenantId)
        )
        .orderBy(desc(requisitions.createdAt));

      const rfqRows = hasPermission(user.role, "rfqs:read")
        ? await tx
            .select({
              id: rfqs.id,
              rfqNumber: rfqs.rfqNumber,
              title: rfqs.title,
              status: rfqs.status,
              submissionDeadline: rfqs.submissionDeadline,
              createdAt: rfqs.createdAt,
            })
            .from(rfqs)
            .where(eq(rfqs.tenantId, user.tenantId))
            .orderBy(desc(rfqs.createdAt))
        : [];

      const poRows = hasPermission(user.role, "po:read")
        ? await tx
            .select({
              id: purchaseOrders.id,
              poNumber: purchaseOrders.poNumber,
              status: purchaseOrders.status,
              totalAmount: purchaseOrders.totalAmount,
              expectedDeliveryDate: purchaseOrders.expectedDeliveryDate,
              supplierId: purchaseOrders.supplierId,
              createdAt: purchaseOrders.createdAt,
            })
            .from(purchaseOrders)
            .where(eq(purchaseOrders.tenantId, user.tenantId))
            .orderBy(desc(purchaseOrders.createdAt))
        : [];

      const pendingSteps = hasPermission(user.role, "approvals:read")
        ? await tx
            .select({
              id: approvalSteps.id,
              entityType: approvalSteps.entityType,
              entityId: approvalSteps.entityId,
              requiredRoleKey: approvalSteps.requiredRoleKey,
              stepOrder: approvalSteps.stepOrder,
              createdAt: approvalSteps.createdAt,
            })
            .from(approvalSteps)
            .where(
              and(
                eq(approvalSteps.tenantId, user.tenantId),
                eq(approvalSteps.status, "PENDING")
              )
            )
            .orderBy(desc(approvalSteps.createdAt))
        : [];

      const supplierRows = hasPermission(user.role, "suppliers:read")
        ? await tx
            .select({
              id: suppliers.id,
              legalName: suppliers.legalName,
              verificationStatus: suppliers.verificationStatus,
            })
            .from(suppliers)
            .where(eq(suppliers.tenantId, user.tenantId))
        : [];

      const grnRows = hasPermission(user.role, "grn:read")
        ? await tx
            .select({
              id: goodsReceipts.id,
              grnNumber: goodsReceipts.grnNumber,
              status: goodsReceipts.status,
              createdAt: goodsReceipts.createdAt,
            })
            .from(goodsReceipts)
            .where(eq(goodsReceipts.tenantId, user.tenantId))
            .orderBy(desc(goodsReceipts.createdAt))
        : [];

      const invoiceRows = hasPermission(user.role, "invoices:read")
        ? await tx
            .select({
              id: invoices.id,
              internalInvoiceNumber: invoices.internalInvoiceNumber,
              supplierInvoiceNumber: invoices.supplierInvoiceNumber,
              status: invoices.status,
              paymentStatus: invoices.paymentStatus,
              totalAmount: invoices.totalAmount,
              createdAt: invoices.createdAt,
            })
            .from(invoices)
            .where(eq(invoices.tenantId, user.tenantId))
            .orderBy(desc(invoices.createdAt))
        : [];

      const [stockSummary, reorderAlerts] = hasPermission(user.role, "inventory:read")
        ? await Promise.all([
            getStockBalances(tx, user.tenantId, { includeZero: false }),
            getReorderAlerts(tx, user.tenantId),
          ])
        : [
            {
              balances: [],
              summary: { totalValuation: "0.0000", totalQuantity: "0.0000", distinctProducts: 0, distinctWarehouses: 0 },
            },
            [],
          ];

      const recentAudits = hasPermission(user.role, "audit:read")
        ? await tx
            .select({
              id: auditLogs.id,
              action: auditLogs.action,
              entityType: auditLogs.entityType,
              entityId: auditLogs.entityId,
              actorRole: auditLogs.actorRole,
              createdAt: auditLogs.createdAt,
            })
            .from(auditLogs)
            .where(eq(auditLogs.tenantId, user.tenantId))
            .orderBy(desc(auditLogs.createdAt))
            .limit(6)
        : [];

      // Compute role-specific assigned tasks
      const tasks: Array<{
        id: string;
        category: string;
        title: string;
        subtitle: string;
        status: string;
        href: string;
        actionLabel: string;
        priority: "high" | "medium" | "normal";
      }> = [];

      // Purchase Executive assigned/actionable tasks
      if (
        user.role === "PURCHASE_EXECUTIVE" ||
        user.role === "PROCUREMENT_MANAGER" ||
        user.role === "COMPANY_ADMIN"
      ) {
        for (const pr of prRows.filter((p) => p.status === "APPROVED").slice(0, 4)) {
          tasks.push({
            id: `pr-rfq-${pr.id}`,
            category: "Sourcing Required",
            title: `${pr.prNumber}: ${pr.title}`,
            subtitle: `Approved PR (Est. ₹${dec(pr.estimatedTotal).toFixed(0)}) ready to float RFQ`,
            status: pr.status,
            href: "/rfqs",
            actionLabel: "Create RFQ",
            priority: "high",
          });
        }
        for (const pr of prRows
          .filter(
            (p) =>
              (p.status === "DRAFT" || p.status === "REVISION_REQUESTED") &&
              (user.role !== "PURCHASE_EXECUTIVE" || p.requesterId === user.userId)
          )
          .slice(0, 3)) {
          tasks.push({
            id: `pr-edit-${pr.id}`,
            category: "Requisition Action",
            title: `${pr.prNumber}: ${pr.title}`,
            subtitle:
              pr.status === "REVISION_REQUESTED"
                ? "Revision requested — update & resubmit"
                : "Draft PR ready to submit",
            status: pr.status,
            href: "/requisitions",
            actionLabel: "Open PR",
            priority: pr.status === "REVISION_REQUESTED" ? "high" : "medium",
          });
        }
        for (const rfq of rfqRows
          .filter((r) => r.status === "DRAFT" || r.status === "EVALUATION")
          .slice(0, 4)) {
          tasks.push({
            id: `rfq-${rfq.id}`,
            category: rfq.status === "DRAFT" ? "Publish RFQ" : "Bid Evaluation",
            title: `${rfq.rfqNumber}: ${rfq.title}`,
            subtitle:
              rfq.status === "DRAFT"
                ? "Draft RFQ ready to publish to invited suppliers"
                : "Quotations received — compare bids & award",
            status: rfq.status,
            href: rfq.status === "DRAFT" ? "/rfqs" : `/quotations?rfqId=${rfq.id}`,
            actionLabel: rfq.status === "DRAFT" ? "Publish RFQ" : "Compare Bids",
            priority: rfq.status === "EVALUATION" ? "high" : "medium",
          });
        }
        for (const po of poRows
          .filter((p) => p.status === "APPROVED" || p.status === "DRAFT")
          .slice(0, 3)) {
          tasks.push({
            id: `po-issue-${po.id}`,
            category: "Purchase Order",
            title: `${po.poNumber}`,
            subtitle:
              po.status === "APPROVED"
                ? "Approved PO ready to issue to supplier"
                : "Draft PO awaiting approval",
            status: po.status,
            href: "/purchase-orders",
            actionLabel: "Open PO",
            priority: po.status === "APPROVED" ? "high" : "normal",
          });
        }
      }

      // Approval tasks (Department Manager, Procurement Manager, Finance Executive, Admin)
      if (hasPermission(user.role, "approvals:decide")) {
        const relevantSteps = pendingSteps.filter((s) => {
          if (user.role === "COMPANY_ADMIN" || user.role === "PROCUREMENT_MANAGER") return true;
          return s.requiredRoleKey === user.role;
        });
        const prMap = new Map(prRows.map((p) => [p.id, p]));
        for (const step of relevantSteps.slice(0, 5)) {
          const linkedPr = prMap.get(step.entityId);
          if (user.role === "DEPARTMENT_MANAGER" && step.entityType === "REQUISITION" && !linkedPr) {
            continue;
          }
          tasks.push({
            id: `step-${step.id}`,
            category: "Approval Pending",
            title: linkedPr
              ? `${linkedPr.prNumber}: ${linkedPr.title}`
              : `${step.entityType} Step #${step.stepOrder}`,
            subtitle: `Requires ${step.requiredRoleKey.replace(/_/g, " ")} sign-off`,
            status: "PENDING",
            href: "/approvals",
            actionLabel: "Review & Decide",
            priority: "high",
          });
        }
      }

      // Warehouse Manager tasks
      if (user.role === "WAREHOUSE_MANAGER" || user.role === "COMPANY_ADMIN") {
        for (const po of poRows
          .filter((p) => ["ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED"].includes(p.status))
          .slice(0, 4)) {
          tasks.push({
            id: `grn-po-${po.id}`,
            category: "Inbound Delivery",
            title: `${po.poNumber} awaiting GRN`,
            subtitle: `Expected delivery: ${po.expectedDeliveryDate}`,
            status: po.status,
            href: "/grns",
            actionLabel: "Record GRN",
            priority: "high",
          });
        }
        for (const grn of grnRows.filter((g) => g.status === "DRAFT").slice(0, 3)) {
          tasks.push({
            id: `grn-draft-${grn.id}`,
            category: "Post GRN",
            title: `${grn.grnNumber} (Draft)`,
            subtitle: "Post to update warehouse stock ledger",
            status: grn.status,
            href: "/grns",
            actionLabel: "Post GRN",
            priority: "high",
          });
        }
      }

      // Finance Executive tasks
      if (user.role === "FINANCE_EXECUTIVE" || user.role === "COMPANY_ADMIN") {
        for (const inv of invoiceRows
          .filter((i) =>
            ["UPLOADED", "EXTRACTED", "DISCREPANCY_FLAGGED", "MATCHED", "FINANCE_APPROVED"].includes(
              i.status
            )
          )
          .slice(0, 5)) {
          tasks.push({
            id: `inv-${inv.id}`,
            category:
              inv.status === "DISCREPANCY_FLAGGED"
                ? "3-Way Match Exception"
                : inv.status === "FINANCE_APPROVED"
                  ? "ERP Handoff Ready"
                  : "Invoice Review",
            title: `${inv.internalInvoiceNumber} (${inv.supplierInvoiceNumber})`,
            subtitle: `Status: ${inv.status.replace(/_/g, " ")}`,
            status: inv.status,
            href: "/invoices",
            actionLabel: "Open Invoice",
            priority: inv.status === "DISCREPANCY_FLAGGED" ? "high" : "medium",
          });
        }
      }

      const activePos = poRows.filter((p) => !["CLOSED", "CANCELLED"].includes(p.status));
      const totalPoSpend = sumMoney(
        poRows
          .filter((p) => ["APPROVED", "ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED", "RECEIVED", "CLOSED"].includes(p.status))
          .map((p) => p.totalAmount)
      );

      return ok(
        {
          mode:
            user.role === "PURCHASE_EXECUTIVE"
              ? "PURCHASE_EXECUTIVE"
              : user.role === "DEPARTMENT_MANAGER"
                ? "DEPARTMENT_MANAGER"
                : user.role === "WAREHOUSE_MANAGER"
                  ? "WAREHOUSE_MANAGER"
                  : user.role === "FINANCE_EXECUTIVE"
                    ? "FINANCE_EXECUTIVE"
                    : "OPERATIONS",
          departments: deptRows,
          budgets: budgetRows,
          pipeline: {
            totalPrs: prRows.length,
            draftOrRevPrs: prRows.filter((p) => ["DRAFT", "REVISION_REQUESTED"].includes(p.status)).length,
            pendingPrs: prRows.filter((p) => ["SUBMITTED", "PENDING_APPROVAL"].includes(p.status)).length,
            approvedPrs: prRows.filter((p) => p.status === "APPROVED").length,
            pendingApprovals: pendingSteps.length,
            activeRfqs: rfqRows.filter((r) => ["DRAFT", "PUBLISHED", "EVALUATION"].includes(r.status)).length,
            evaluationRfqs: rfqRows.filter((r) => r.status === "EVALUATION").length,
            activePos: activePos.length,
            totalPoSpend,
            verifiedSuppliers: supplierRows.filter((s) => s.verificationStatus === "VERIFIED").length,
            pendingSuppliers: supplierRows.filter((s) => s.verificationStatus === "PENDING").length,
            draftGrns: grnRows.filter((g) => g.status === "DRAFT").length,
            postedGrns: grnRows.filter((g) => g.status === "POSTED").length,
            totalInvoices: invoiceRows.length,
            flaggedInvoices: invoiceRows.filter((i) => i.status === "DISCREPANCY_FLAGGED").length,
            inventoryValuation: stockSummary.summary.totalValuation,
            unitsOnHand: stockSummary.summary.totalQuantity,
            shortageCount: reorderAlerts.length,
          },
          tasks: tasks.slice(0, 10),
          reorderAlerts: reorderAlerts.slice(0, 5),
          auditLogs: recentAudits,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
