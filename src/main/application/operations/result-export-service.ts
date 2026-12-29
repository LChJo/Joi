import type { CreateResultExport } from "../../../shared/result-export.js";
import type { ResultExportPorts } from "../ports/result-export.js";
import { DomainError } from "../../domain/errors.js";
export class ResultExportService {
  constructor(private readonly ports: ResultExportPorts) {}
  async create(input: CreateResultExport) {
    if (!["md", "pdf", "png"].includes(input.format) || !/^[\w-]{1,100}$/.test(input.idempotencyKey)) throw new DomainError("export_invalid", "export_invalid");
    const existing = await this.ports.find?.(input);
    if (existing) return existing;
    const { format, digest, idempotencyKey, ...source } = input;
    const snapshot = await this.ports.read(source);
    if (!snapshot?.body.trim()) throw new DomainError("export_empty", "export_empty");
    if (await this.ports.digest(snapshot.body) !== digest) throw new DomainError("export_snapshot_changed", "export_snapshot_changed");
    return this.ports.create({ ...source, format, digest, idempotencyKey, ...snapshot });
  }
  get(exportId: string) { return this.ports.get(exportId); }
  open(exportId: string, reveal: boolean) { return this.ports.open(exportId, reveal); }
}
