import { useState, type ReactElement } from "react";
import { Button, Dialog, InfoBar, Radio, RadioGroup, Select, TextArea, TextField } from "../../ui/index.js";
import { EXAMPLE_GEMINI_CONFIGURATION, parseGeminiConfiguration, type GeminiPublicConfiguration } from "../../gemini-configuration-import.js";
import { useDrawerT } from "./drawer-messages.js";
import { cloneProtected, publicDraft, validProtected, type GeminiPublicDraft, type ProtectedDraft, type ProtectedField } from "./gemini-model.js";

export function ProtectedEditor({ initial, onApply, onCancel }: {
  initial: ProtectedDraft; onApply(value: ProtectedDraft): void; onCancel(): void;
}): ReactElement {
  const t = useDrawerT(); const [editing, setEditing] = useState(() => cloneProtected(initial));
  const [invalid, setInvalid] = useState(false);
  return <Dialog title={t("connections.geminiDrawer.protected")} isOpen onOpenChange={open => { if (!open) onCancel(); }}
    data-testid="gemini-protected-dialog" className="connections-editor-dialog"
    footer={<><Button variant="ghost" data-testid="gemini-protected-cancel" onPress={onCancel}>{t("connections.geminiDrawer.cancel")}</Button>
      <Button variant="primary" data-testid="gemini-protected-apply" onPress={() => {
        if (!validProtected(editing)) { setInvalid(true); return; } onApply(cloneProtected(editing));
      }}>{t("connections.geminiDrawer.apply")}</Button></>}>
    <p className="connections-muted">{t("connections.geminiDrawer.neverShown")}</p>
    {(["ownerSubject", "introspectionAuthorization"] as const).map((field: ProtectedField) => {
      const owner = field === "ownerSubject"; const value = editing[field];
      return <div className="connections-protected-field" key={field}>
        <Select label={t(owner ? "connections.geminiDrawer.owner" : "connections.geminiDrawer.authorization")}
          value={value.action} testId={owner ? "gemini-owner-action" : "gemini-authorization-action"}
          onChange={action => { setInvalid(false); setEditing(current => ({ ...current, [field]: action === "replace"
            ? { action, value: current[field].action === "replace" ? current[field].value : "" } : { action } })); }}
          options={[
            { value: "keep", label: t("connections.geminiDrawer.keep") },
            { value: "replace", label: t("connections.geminiDrawer.replace") },
            { value: "forget", label: t("connections.geminiDrawer.clear") },
          ]} />
        {value.action === "replace" && <TextField type="password" autoComplete="off"
          label={t(owner ? "connections.geminiDrawer.newOwner" : "connections.geminiDrawer.newAuthorization")}
          value={value.value} onChange={text => setEditing(current => ({ ...current, [field]: { action: "replace", value: text } }))}
          data-testid={owner ? "gemini-owner-subject" : "gemini-introspection-authorization"} />}
      </div>;
    })}
    {invalid && <InfoBar tone="error">{t("connections.geminiDrawer.replaceEmpty")}</InfoBar>}
  </Dialog>;
}

export function ConfigurationReview({ kind, onApply, onCancel }: {
  kind: "import" | "preset"; onApply(value: GeminiPublicDraft): void; onCancel(): void;
}): ReactElement {
  const t = useDrawerT(); const [text, setText] = useState(""); const [preview, setPreview] = useState<GeminiPublicConfiguration | null>(null);
  const [preset, setPreset] = useState("example"); const [invalid, setInvalid] = useState(false);
  const reviewed = kind === "import" ? preview === null ? null : publicDraft(preview) : publicDraft(preset === "example" ? EXAMPLE_GEMINI_CONFIGURATION : null);
  const labels = { publicMcpUrl: "publicUrl", oauthDiscoveryUrl: "discoveryUrl", introspectionUrl: "introspectionUrl", clientId: "clientId", loopbackPort: "port" } as const;
  return <Dialog title={t(kind === "import" ? "connections.geminiDrawer.importTitle" : "connections.geminiDrawer.presetTitle")}
    isOpen onOpenChange={open => { if (!open) onCancel(); }} className="connections-editor-dialog"
    data-testid={kind === "import" ? "gemini-import-dialog" : "gemini-preset-dialog"}
    footer={<><Button variant="ghost" onPress={onCancel}>{t("connections.geminiDrawer.cancel")}</Button>
      {kind === "import" && <Button data-testid="gemini-import-preview" onPress={() => {
        try { setPreview(parseGeminiConfiguration(text)); setInvalid(false); } catch { setPreview(null); setInvalid(true); }
      }}>{t("connections.geminiDrawer.preview")}</Button>}
      <Button variant="primary" data-testid="gemini-review-apply" isDisabled={reviewed === null}
        onPress={() => { if (reviewed !== null) onApply(reviewed); }}>{t("connections.geminiDrawer.apply")}</Button></>}>
    {kind === "import" ? <TextArea label={t("connections.geminiDrawer.importJson")} value={text} rows={6} mono
      data-testid="gemini-import-json" maxLength={65536} description={t("connections.geminiDrawer.importHint")}
      onChange={value => { setText(value); setPreview(null); setInvalid(false); }} /> :
      <RadioGroup label={t("connections.geminiDrawer.preset")} labelHidden value={preset} onChange={setPreset}>
        <Radio value="example" title={t("connections.geminiDrawer.example")} description={t("connections.geminiDrawer.exampleHint")} />
        <Radio value="blank" title={t("connections.geminiDrawer.blank")} description={t("connections.geminiDrawer.blankHint")} />
      </RadioGroup>}
    {invalid && <InfoBar tone="error">{t("connections.geminiDrawer.importInvalid")}</InfoBar>}
    {reviewed !== null && <dl className="connections-review" data-testid="gemini-import-review">
      {(Object.keys(labels) as (keyof GeminiPublicDraft)[]).map(key => <div key={key}>
        <dt>{t(`connections.geminiDrawer.${labels[key]}`)}</dt><dd>{reviewed[key] || "—"}</dd>
      </div>)}
    </dl>}
  </Dialog>;
}
