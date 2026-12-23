interface InstallOffer {
  packaged: boolean;
  platform: string;
  executable: string;
  confirm: () => Promise<boolean>;
  copy: () => boolean;
  onFailure: () => Promise<void>;
}

/** Finder drag installs and ordinary launches never pass through this prompt. */
export async function offerDmgInstall(input: InstallOffer): Promise<boolean> {
  if (!input.packaged || input.platform !== "darwin" || !input.executable.startsWith("/Volumes/")) return false;
  if (!(await input.confirm())) return false;
  try {
    if (input.copy()) return true;
  } catch {
    // A read-only volume or an existing app may prevent the native copy.
  }
  await input.onFailure();
  return false;
}
