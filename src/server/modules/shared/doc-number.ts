import { sql } from "drizzle-orm";
import type { AppDatabase } from "@/server/db/client";

export async function generateNextDocNumber(
  tx: AppDatabase,
  tenantId: string,
  prefix: "PR" | "RFQ" | "QT" | "PO" | "GRN" | "INV",
  tableName:
    | "requisitions"
    | "rfqs"
    | "quotations"
    | "purchase_orders"
    | "goods_receipts"
    | "invoices",
  columnName:
    | "pr_number"
    | "rfq_number"
    | "quote_number"
    | "po_number"
    | "grn_number"
    | "internal_invoice_number"
): Promise<string> {
  const res = await tx.execute(
    sql`SELECT app_next_doc_number(${tenantId}::uuid, ${prefix}, ${tableName}, ${columnName}) AS doc_num`
  );
  const rows = (res as unknown as { rows?: Array<{ doc_num: string }> }).rows ?? [];
  const docNum = rows[0]?.doc_num;
  if (!docNum) {
    throw new Error(`Failed to generate next document number for ${tableName}.${columnName}`);
  }
  return docNum;
}
