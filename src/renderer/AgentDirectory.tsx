import { CheckCircleIcon, PlusIcon } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import type { PartnerDto } from "../shared/joi";
import { starterRoleFor, starterRoles, starterScenes } from "../shared/starter-scenes";
import { Face, Team, Blank } from "./ChatIdentity";
import { useDesk } from "./useDesktopChat";
import { t } from "./i18n";
import { tryScene } from "./useChatSend";

interface DirectoryProps {
  partners: PartnerDto[];
  edit: (member: PartnerDto | null) => void;
  tab: "partners" | "scenarios";
  change: ((tab: "partners" | "scenarios") => void) | undefined;
  notice: ReactNode;
  actions: (member: PartnerDto) => ReactNode;
  status: (member: PartnerDto) => ReactNode;
  loaded: boolean;
}

function order(member: PartnerDto) {
  const role = starterRoleFor(member.partnerId);
  return role ? Object.keys(starterRoles).indexOf(role) : Object.keys(starterRoles).length;
}

export function AgentDirectory({ partners, edit, tab, change, notice, actions, status, loaded }: DirectoryProps) {
  const desk = useDesk();
  const sorted = partners.filter((p) => p.status !== "DELETED").sort((a, b) => order(a) - order(b));
  const roles = new Set(
    sorted.filter((member) => member.status === "ACTIVE").flatMap((member) => starterRoleFor(member.partnerId) ?? []),
  );
  const people = String(roles.size);
  return (
    <section className="page agent-directory">
      <h1>{t("desk.agentDirectory")}</h1>
      <div className="line">
        <div className="tabs" role="tablist" aria-label={t("desk.agentDirectory")}>
          {(["partners", "scenarios"] as const).map((value) => (
            <button
              type="button"
              key={value}
              role="tab"
              aria-selected={tab === value}
              className={tab === value ? "selected" : ""}
              onClick={() => change?.(value)}
            >
              {t(value === "partners" ? "desk.allAgents" : "desk.sceneSets")}
            </button>
          ))}
        </div>
        <div className="spacer" />
        <button type="button" className="pill primary" onClick={() => edit(null)}>
          <PlusIcon />
          {t("desk.newAgent")}
        </button>
      </div>
      {notice}
      {tab === "partners" ? (
        !loaded ? (
          <Blank title={t("partners.loadingPartnerCatalog")} />
        ) : !sorted.length ? (
          <Blank title={t("desk.noAgent")} hint={t("desk.noAgentHint")} />
        ) : (
          <div className="directory">
            {sorted.map((member) => {
              const { partnerId: id, displayName: name, description, inFlightCount } = member;
              const role = starterRoleFor(id);
              const duty = role ? t(`starters.${role}.duty`) : (member.capabilities[0] ?? member.engine);
              const profile = role && (!description || description === starterRoles[role][1]) ? t(`starters.${role}.profile`) : description;
              const sets = role
                ? starterScenes.filter((scene) => scene.roles.some((entry) => entry === role)).map((scene) => t(`starters.${scene.id}.title`))
                : [];
              const available = member.status === "ACTIVE";
              const waiting = desk.waitTasks.some(
                (task) =>
                  task.goal?.questions?.some((q) => q.status === "ACTIVE" && q.sourceName === name) &&
                  task.participantIds.includes(id),
              );
              return (
                <article key={id}>
                  <div className="agent-extra desk-native">{actions(member)}</div>
                  <Face id={id} size={60} state={waiting ? "wait" : inFlightCount ? "running" : "idle"} />
                  <h2>{name}</h2>
                  <strong>{duty}</strong>
                  <p>{profile ?? t("partners.noDescriptionYetAddASentenceSoJoiKnows")}</p>
                  {sets.length > 0 && <small className="catalog-scene">{sets.join(" · ")}</small>}
                  <small>
                    {member.kind === "local-pi" ? t("partners.local") : t("partners.remoteA2a")} ·{" "}
                    {waiting
                      ? t("desk.wait")
                      : inFlightCount
                        ? t("desk.progress", { n: inFlightCount })
                        : t(available ? "desk.canJoin" : "status.disabled")}
                  </small>
                  {status(member)}
                  <div className="actions">
                    {available && (
                      <button
                        type="button"
                        className="pill"
                        onClick={() => desk.setModal({ kind: "join", title: name, partnerIds: [id] })}
                      >
                        {t("desk.join")}
                      </button>
                    )}
                    <button type="button" className="link" onClick={() => edit(member)}>
                      {t("desk.edit")}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )
      ) : (
        <>
          {loaded && (
            <p className="catalog-note">
              {roles.size === Object.keys(starterRoles).length ? (
                <>
                  <CheckCircleIcon />
                  {t("desk.scenesInstalled", { n: starterScenes.length, people })}
                </>
              ) : (
                t("desk.sceneAvailable", { people })
              )}
            </p>
          )}
          <div className="catalog-sets">
            {starterScenes.map((scene) => {
              const members = scene.roles.flatMap(
                (key) => sorted.find((m) => starterRoleFor(m.partnerId) === key && m.status === "ACTIVE") ?? [],
              );
              const ids = members.map((member) => member.partnerId);
              return (
                <article className="row scene-row" key={scene.id}>
                  <Team ids={ids} size={38} />
                  <div className="grow">
                    <h2>{t(`starters.${scene.id}.title`)}</h2>
                    <small>{[members.map((m) => m.displayName).join("、"), t(`starters.${scene.id}.hint`)].filter(Boolean).join(" · ")}</small>
                  </div>
                  <div>
                    <button className="link" title={t(`starters.${scene.id}.example`)} type="button" onClick={() => tryScene(desk, scene)}>
                      {t("desk.try")}
                    </button>
                    {ids.length ? (
                      <button
                        type="button"
                        className="pill"
                        onClick={() =>
                          desk.setModal({ kind: "join", title: t(`starters.${scene.id}.title`), example: t(`starters.${scene.id}.example`), partnerIds: ids })
                        }
                      >
                        {t("desk.join")}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="pill"
                        onClick={() => desk.beginCreate({ text: t(`starters.${scene.id}.example`), partnerIds: [] })}
                      >
                        {t("desk.newGroup")}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </section>
  );
}
