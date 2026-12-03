import { CaretDownIcon } from "@phosphor-icons/react";
import { useId, useState } from "react";
import { t, useI18n } from "./i18n";
import type { DigitalLifeApi } from "./api";

interface Source {
  sourceId: string;
  displayName: string;
  activeModel: { id: string };
}

export function LeaderModelOrder({
  api,
  saved,
  sources,
  onSaved,
}: {
  api: Pick<DigitalLifeApi, "updateSettings">;
  saved: string[];
  sources: Source[];
  onSaved?: (order: string[]) => void;
}) {
  useI18n();
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState(saved);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const label = (id: string) => {
    const source = sources.find((s) => s.sourceId === id);
    return source ? `${source.displayName} · ${source.activeModel.id}` : id;
  };
  const save = async () => {
    setSaving(true);
    setFailed(false);
    try {
      const result = await api.updateSettings({ joiModelSources: draft });
      onSaved?.(result.joiModelSources ?? []);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <section className="leader-model-order">
      <button type="button" className="leader-model-order-summary" aria-expanded={expanded} aria-controls={panelId} onClick={() => setExpanded(!expanded)}>
        <strong>{t("settings.leaderModels")}</strong>
        <span>{t(saved.length === 0 ? "settings.leaderFollowOrder" : "settings.leaderCustomOrder")}</span>
        <CaretDownIcon size={16} aria-hidden="true" />
      </button>
      <fieldset id={panelId} className="leader-model-order-editor" hidden={!expanded} disabled={saving} aria-label={t("settings.leaderModels")}>
        <p>{t("settings.leaderRouteHelp")}</p>
        {draft.length > 0 && <ol>
          {draft.map((id, index) => (
            <li key={id}>
              <span>{label(id)}</span>
              <div className="leader-model-order-row-actions">
                <button
                  type="button"
                  className="chip"
                  aria-label={t("settings.leaderPromote") + " " + label(id)}
                  disabled={index === 0}
                  onClick={() => setDraft([id, ...draft.filter((item) => item !== id)])}
                >
                  {t("settings.leaderPromote")}
                </button>
                <button type="button" className="chip" onClick={() => setDraft(draft.filter((item) => item !== id))}>
                  {t("home.remove2f752c")}
                </button>
              </div>
            </li>
          ))}
        </ol>}
        <select
          aria-label={t("settings.leaderAddRoute")}
          value=""
          onChange={(e) => {
            if (e.target.value) setDraft([...draft, e.target.value]);
          }}
        >
          <option value="">{t("settings.leaderAddRoute")}</option>
          {sources
            .filter((source) => !draft.includes(source.sourceId))
            .map((source) => (
              <option key={source.sourceId} value={source.sourceId}>
                {label(source.sourceId)}
              </option>
            ))}
        </select>
        <div className="leader-model-order-actions">
          {draft.length > 0 && <button className="button quiet" type="button" onClick={() => setDraft([])}>
            {t("settings.leaderRestoreOrder")}
          </button>}
          <button
            className="button quiet"
            type="button"
            onClick={() => void save()}
            disabled={JSON.stringify(draft) === JSON.stringify(saved)}
          >
            {t("settings.leaderSave")}
          </button>
        </div>
        {failed && <p role="alert">{t("settings.leaderSaveFailed")}</p>}
      </fieldset>
    </section>
  );
}
