import { starterRoles, starterScenes } from "../../src/shared/starter-scenes.js";
import { createRuntimeFixture, type RuntimeFixture } from "../support/runtime-fixture.js";

describe("starter agent installation", () => {
  let fixture: RuntimeFixture;

  beforeEach(async () => { fixture = await createRuntimeFixture(); });
  afterEach(async () => { await fixture.close(); });

  it("J10–11 installs all shared identities offline and respects edits, disabled and deleted partners on retry", async () => {
    const { partners } = fixture;
    await Promise.all([partners.ensureStarters(), partners.ensureStarters()]);
    expect(starterScenes).toHaveLength(12);
    expect(starterScenes.map(scene => scene.title)).toEqual(expect.arrayContaining(["PPT 制作", "Excel 分析"]));
    const roles = new Set(starterScenes.flatMap(scene => [...scene.roles]));
    expect(roles).toEqual(new Set(Object.keys(starterRoles)));
    const people = await fixture.partners.list();
    expect(people).toHaveLength(18);
    const editor = people.find(item => item.displayName === "小墨");
    if (!editor) throw new Error("missing editor");
    await fixture.partners.update(editor.partnerId, { ...editor, displayName: "Editor" });
    await fixture.partners.disable("scenario_starter_rose");
    await fixture.partners.delete("scenario_starter_mint");
    await fixture.partners.ensureStarters();
    expect(await fixture.partners.inspect(editor.partnerId)).toMatchObject({ displayName: "Editor" });
    expect(await fixture.partners.inspect("scenario_starter_rose")).toMatchObject({ status: "DISABLED" });
    expect(await partners.list()).toHaveLength(17);
  });

  it("J10 isolates an interrupted install and retries just the missing role", async () => {
    const add = vi.spyOn(fixture.partners, "add").mockRejectedValueOnce(new Error("interrupted"));
    expect(await fixture.partners.ensureStarters()).toEqual(["lime"]);
    expect(await fixture.partners.list()).toHaveLength(17);
    expect(await fixture.partners.ensureStarters()).toEqual([]);
    expect(add).toHaveBeenCalledTimes(19);
  });

  it("fills in missing roles on upgrade without overwriting existing identities or installing Skills", async () => {
    const { partners } = fixture;
    await partners.add({ partnerId: "scenario_starter_mint", kind: "local-pi", displayName: "My developer", description: "Developer", capabilities: ["coding"], tools: [], skills: [], prompt: "Developer" });
    await partners.add({ partnerId: "scenario_programming_reviewer", kind: "local-pi", displayName: "My reviewer", description: "Review", capabilities: ["review"], tools: [], skills: [], prompt: "Review" });
    expect(await partners.ensureStarters()).toEqual([]);
    const people = await partners.list();
    expect(people).toHaveLength(19);
    expect(people.every(person => !person.skills.length)).toBe(true);
    expect(people.find(p => p.partnerId === "scenario_starter_mint")?.displayName).toBe("My developer");
    expect(people.find(p => p.partnerId === "scenario_programming_reviewer")?.displayName).toBe("My reviewer");
  });
});
