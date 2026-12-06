import { z } from "zod";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { extractInvoiceFromContent } from "@/server/modules/invoices/ocr.service";

const ocrJsonSchema = z.object({
  rawText: z.string().max(500_000).optional(),
  contentBase64: z.string().max(2_000_000).optional(),
  fileName: z.string().trim().max(255).optional(),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "invoices:manage", async () => {
      const contentType = req.headers.get("content-type") ?? "";
      let contentToParse: string | Buffer = "";
      let fileName: string | undefined;

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        const fileEntry = formData.get("file");
        const textEntry = formData.get("rawText");
        const nameEntry = formData.get("fileName");

        if (fileEntry instanceof File) {
          contentToParse = Buffer.from(await fileEntry.arrayBuffer());
          fileName = fileEntry.name || (typeof nameEntry === "string" ? nameEntry : undefined);
        } else if (typeof textEntry === "string" && textEntry.trim().length > 0) {
          contentToParse = textEntry;
          fileName = typeof nameEntry === "string" ? nameEntry : undefined;
        }
      } else {
        let rawBody: unknown;
        try {
          rawBody = await req.json();
        } catch {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "Invalid or empty JSON request body.",
            400
          );
        }

        const parsed = ocrJsonSchema.parse(rawBody);
        fileName = parsed.fileName;
        if (parsed.rawText && parsed.rawText.trim().length > 0) {
          contentToParse = parsed.rawText;
        } else if (parsed.contentBase64 && parsed.contentBase64.trim().length > 0) {
          contentToParse = Buffer.from(parsed.contentBase64, "base64");
        }
      }

      const isEmpty =
        typeof contentToParse === "string"
          ? contentToParse.trim().length === 0
          : contentToParse.byteLength === 0;

      if (isEmpty) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "Provide non-empty rawText, contentBase64, or a file upload for OCR extraction.",
          400
        );
      }

      const extracted = extractInvoiceFromContent(contentToParse, fileName);
      return ok(extracted, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
