import { offerDmgInstall } from "../../src/main/composition/dmg-launch.js";

describe("J09 macOS installation from a mounted volume", () => {
  const input = () => ({
    platform: "darwin",
    packaged: true,
    executable: "/Volumes/joi/joi.app/Contents/MacOS/joi",
    confirm: vi.fn().mockResolvedValue(true),
    copy: vi.fn().mockReturnValue(true),
    onFailure: vi.fn().mockResolvedValue(undefined),
  });
  it("never copies an ordinary launch, a development run, or an already installed app", async () => {
    for (const props of [
      { platform: "win32" },
      { packaged: false },
      { executable: "/Applications/joi.app/Contents/MacOS/joi" },
    ]) {
      const request = { ...input(), ...props };
      expect(await offerDmgInstall(request)).toBe(false);
      expect(request.confirm).not.toHaveBeenCalled();
      expect(request.copy).not.toHaveBeenCalled();
    }
  });
  it("requires a click, starts the new copy only on success, and keeps a current-volume launch usable after cancellation or failure", async () => {
    const request = input();
    request.confirm.mockResolvedValueOnce(false);
    expect(await offerDmgInstall(request)).toBe(false);
    expect(request.copy).not.toHaveBeenCalled();
    expect(await offerDmgInstall(request)).toBe(true);
    request.copy.mockReturnValueOnce(false).mockImplementationOnce(() => {
      throw Error("unavailable");
    });
    expect(await offerDmgInstall(request)).toBe(false);
    expect(await offerDmgInstall(request)).toBe(false);
    expect(request.onFailure).toHaveBeenCalledTimes(2);
  });
});
