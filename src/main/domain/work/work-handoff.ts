/** Private semantic result metadata. Acceptance remains an independent runtime fact. */
export interface WorkHandoff {
  version: 1;
  conclusion: string;
  requirementIds: string[];
  evidenceResultIds: string[];
  artifactRefs: string[];
  unresolved: string[];
  conflicts: string[];
  deliveryReceipts?: { requirementId: string; target: string; reference: string }[];
  /** The assigned reviewer's semantic verdict; never a host verification result. */
  reviewVerdict?: "ACCEPTED" | "REJECTED";
}

export type WorkHandoffStatus = "INVALID" | "MISSING" | "PROVIDED";
export type ParsedWorkHandoff = { status: "INVALID" | "MISSING" } | { status: "PROVIDED"; handoff: WorkHandoff };

const referenceArray = { type: "array", maxItems: 128, items: { type: "string", minLength: 1, maxLength: 256 } } as const;
const issueArray = { type: "array", maxItems: 32, items: { type: "string", minLength: 1, maxLength: 2000 } } as const;
const receiptText = { type: "string", minLength: 1, maxLength: 512 } as const;
const deliveryReceipts = { type: "array", maxItems: 32, items: { type: "object", additionalProperties: false,
  required: ["requirementId", "target", "reference"], properties: { requirementId: receiptText, target: receiptText, reference: receiptText } } } as const;
export const WORK_HANDOFF_SCHEMA = {
  type: "object", additionalProperties: false,
  required: ["version", "conclusion", "requirementIds", "evidenceResultIds", "artifactRefs", "unresolved", "conflicts"],
  properties: {
    version: { type: "integer", enum: [1] },
    conclusion: { type: "string", minLength: 1, maxLength: 6000 },
    requirementIds: referenceArray, evidenceResultIds: referenceArray, artifactRefs: referenceArray,
    unresolved: issueArray, conflicts: issueArray, deliveryReceipts,
    reviewVerdict: { anyOf: [{ type: "string", enum: ["ACCEPTED", "REJECTED"] }, { type: "null" }] },
  },
} as const;

// Structured-output providers require every declared property to be required.
export const STRICT_WORK_HANDOFF_SCHEMA = { ...WORK_HANDOFF_SCHEMA, required: [...WORK_HANDOFF_SCHEMA.required, "reviewVerdict", "deliveryReceipts"] } as const;

export const WORK_HANDOFF_INSTRUCTION = "Deliver the complete requested answer and a private semantic handoff in your final completion. The handoff states the conclusion, requirementIds, evidenceResultIds, artifactRefs, unresolved issues and conflicts; use empty arrays when none. For a deliveryTarget, inspect the destination and include a deliveryReceipts entry with its exact requirementId, target and observed destination-side confirmation reference (document revision, operation receipt or read-back). A local artifact or intended write supplies no receipt. Preserve missing delivery in unresolved. Cite only identifiers actually present in your evidence. When expressly assigned independent review, give reviewVerdict ACCEPTED or REJECTED for the precise assigned requirements and evidence; otherwise use null. Do not claim verifier acceptance.";

function strings(value: unknown, count: number, length: number): value is string[] {
  return Array.isArray(value) && value.length <= count
    && value.every((item: unknown) => typeof item === "string" && item.trim().length > 0 && item.length <= length);
}

export function parseWorkHandoff(value: unknown): ParsedWorkHandoff {
  if (value === undefined || value === null) return { status: "MISSING" };
  if (typeof value !== "object" || Array.isArray(value)) return { status: "INVALID" };
  const row = value as Record<string, unknown>;
  const keys = WORK_HANDOFF_SCHEMA.required;
  if (!keys.every(key => Object.hasOwn(row, key)) || Object.keys(row).some(key => !Object.hasOwn(WORK_HANDOFF_SCHEMA.properties, key))
    || row.version !== 1 || typeof row.conclusion !== "string" || row.conclusion.trim() === "" || row.conclusion.length > 6000
    || !strings(row.requirementIds, 128, 256) || !strings(row.evidenceResultIds, 128, 256) || !strings(row.artifactRefs, 128, 256)
    || !strings(row.unresolved, 32, 2000) || !strings(row.conflicts, 32, 2000)
    || (row.reviewVerdict !== undefined && row.reviewVerdict !== null && row.reviewVerdict !== "ACCEPTED" && row.reviewVerdict !== "REJECTED")) return { status: "INVALID" };
  const receipts: NonNullable<WorkHandoff["deliveryReceipts"]> = [];
  if (row.deliveryReceipts !== undefined) {
    if (!Array.isArray(row.deliveryReceipts) || row.deliveryReceipts.length > deliveryReceipts.maxItems) return { status: "INVALID" };
    for (const entry of row.deliveryReceipts as unknown[]) {
      if (typeof entry !== "object" || entry === null || Object.keys(entry).length !== 3) return { status: "INVALID" };
      const { requirementId, target, reference } = entry as Record<string, unknown>;
      if (typeof requirementId !== "string" || !row.requirementIds.includes(requirementId)
        || typeof target !== "string" || typeof reference !== "string"
        || !strings([requirementId, target, reference], 3, receiptText.maxLength)) return { status: "INVALID" };
      receipts.push({ requirementId, target, reference });
    }
  }
  return { status: "PROVIDED", handoff: {
    version: 1, conclusion: row.conclusion,
    requirementIds: [...new Set(row.requirementIds)], evidenceResultIds: [...new Set(row.evidenceResultIds)],
    artifactRefs: [...new Set(row.artifactRefs)], unresolved: [...row.unresolved], conflicts: [...row.conflicts],
    ...(receipts.length === 0 ? {} : { deliveryReceipts: receipts }),
    ...(row.reviewVerdict === "ACCEPTED" || row.reviewVerdict === "REJECTED" ? { reviewVerdict: row.reviewVerdict } : {}),
  } };
}
