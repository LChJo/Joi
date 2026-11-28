import { createLocalBashOperations, type BashOperations } from "@earendil-works/pi-coding-agent";
import { DomainError } from "../../domain/errors.js";

export interface ShellResourceLimits { perCallBytes: number; executionBytes: number }
export interface ShellResourceObserver {
  onOutput?: (bytes: number) => void;
  onOutputLimit?: () => void;
  registerTemporaryFile?: (file: string) => void;
}

/** Resource budgets are shared by all calls using one execution's tool instance. */
export function boundedShellOperations(limits: ShellResourceLimits, observer: ShellResourceObserver, base: BashOperations = createLocalBashOperations()): BashOperations {
  if (![limits.perCallBytes, limits.executionBytes].every(value => Number.isSafeInteger(value) && value > 0)) throw new DomainError("shell_output_budget_invalid", "Shell output budgets must be positive byte counts.");
  let totalBytes = 0;
  return { exec: async (command, cwd, options) => {
    const limitError = () => new DomainError("partner_tool_output_limit", "partner_tool_output_limit: shell output exceeded its byte budget.");
    if (totalBytes >= limits.executionBytes) {
      try { observer.onOutputLimit?.(); } catch { /* The resource limit remains authoritative. */ }
      throw limitError();
    }
    let callBytes = 0;
    const state = { exceeded: false };
    const lifetime = new AbortController();
    const signal = options.signal === undefined ? lifetime.signal : AbortSignal.any([lifetime.signal, options.signal]);
    let result: { exitCode: number | null };
    try {
      result = await base.exec(command, cwd, { ...options, signal, onData: data => {
        if (state.exceeded) return;
        const remaining = Math.min(limits.perCallBytes - callBytes, limits.executionBytes - totalBytes);
        const accepted = data.subarray(0, Math.min(data.byteLength, remaining));
        callBytes += accepted.byteLength; totalBytes += accepted.byteLength;
        if (accepted.byteLength > 0) options.onData(accepted);
        try { observer.onOutput?.(data.byteLength); } catch { /* Observers cannot control shell execution. */ }
        if (data.byteLength > remaining) {
          state.exceeded = true;
          lifetime.abort();
          try { observer.onOutputLimit?.(); } catch { /* The resource abort remains authoritative. */ }
        }
      } });
    } catch (error) {
      throw state.exceeded ? limitError() : error;
    }
    if (state.exceeded) throw limitError();
    return result;
  } };
}
