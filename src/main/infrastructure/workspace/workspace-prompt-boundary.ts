/**
 * Authoritative workspace-root boundary shared by every partner engine runtime.
 * Work acceptance checks (FILE_EXISTS / FILE_CONTAINS_EXACT) resolve their relative
 * paths against the Work execution root and can never reference files outside it, so
 * the executing partner must be told that root explicitly: task text that calls another
 * directory (for example a repository checkout) the "workspace root" would otherwise
 * send deliverables somewhere verification cannot see.
 */
export function workspaceRootBoundaryLine(workspacePath: string | undefined): string {
  if (workspacePath === undefined) return "Workspace: unavailable; workspace tools are disabled.";
  return `Workspace root (authoritative): ${workspacePath}. Acceptance checks (FILE_EXISTS / FILE_CONTAINS_EXACT) resolve their relative paths against this root and can never reference files outside it, so every deliverable an acceptance check names must be created inside this root even when the task text calls another directory the workspace root. ${workspaceImageGuidance}`;
}

export const workspaceImageGuidance = "When the user needs to see a local image (especially a QR code), include Markdown such as ![Scan to sign in](login.png) in the question itself or in your reply. Use the actual workspace-relative path to a raster image, with forward slashes. Keep temporary sign-in images private to this task. Never paste raw image bytes, send them externally or require a Desktop copy.";

/**
 * Reads are permitted independently of any write policy.
 * State that permission first so write restrictions cannot imply an outside-read restriction.
 * The line stays engine-neutral: pi/claude writes are unconfined (CC Safety Net guards them),
 * codex writes are OS-sandboxed; each engine prompt states its own write policy separately.
 */
export function workspaceReadScopeLine(): string {
  return "Reads are never confined: you can read any path on this machine — inside or outside the workspace — with your read tools or shell commands, and reading requires no permission; examine reference repositories, user directories, installed skill folders, and configuration files freely.";
}
