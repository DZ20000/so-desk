import { useEffect, useRef, useState, type ReactElement } from "react";
import { desktopApi } from "../../platform/bridge.js";
import { copyText } from "../../platform/clipboard.js";
import { Button, Dialog, IconButton, TextArea } from "../../ui/index.js";
import { ConversationModelPicker } from "./ConversationModelPicker.js";
import { completedConversation, onlineModels, type ConversationModel, type ConversationReceipt, type CreationRoute } from "./conversation-models.js";
import { useConversationT } from "./conversation-messages.js";
import "./conversation-composer.css";

export function NewConversationComposer({ isOpen, onClose }: { readonly isOpen: boolean; readonly onClose: (finished: boolean) => void }): ReactElement {
  const t = useConversationT();
  const [models, setModels] = useState<readonly ConversationModel[]>([]);
  const [selected, setSelected] = useState<ConversationModel>();
  const [loading, setLoading] = useState(true);
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const [jobId, setJobId] = useState<string>();
  const [receipt, setReceipt] = useState<ConversationReceipt>();
  const [answer, setAnswer] = useState<string>();
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const inFlight = useRef(false);
  const userSelected = useRef(false);
  useEffect(() => {
    let active = true;
    let pending = 2;
    const catalogs: ConversationModel[] = [];
    let defaultOnlineModel: string | null | undefined;
    const publish = (choices: readonly ConversationModel[]) => {
      if (!active) return;
      catalogs.push(...choices);
      const all = [...catalogs].sort((a, b) => a.source === b.source ? 0 : a.source === "chatgpt" ? -1 : 1);
      setModels(all);
      if (!userSelected.current) setSelected(all.find(model => model.source === "chatgpt" && model.id === defaultOnlineModel) ?? all[0]);
    };
    const settled = () => { if (active && --pending === 0) setLoading(false); };
    const api = desktopApi();
    void (async () => {
      try {
        const manifest = await api.getManifest();
        const hasOnline = ["conversations.creation_route", "conversations.create", "conversations.create_status", "conversations.create_recover"]
          .every(name => manifest?.tools.some(tool => tool.name === name));
        if (hasOnline) {
          const route = await api.invokeTool<CreationRoute>("conversations.creation_route", {});
          defaultOnlineModel = route.modelSelection?.defaultModel;
          publish(onlineModels(route));
        }
      } catch { /* The API catalog can still be used independently. */ }
      finally { settled(); }
    })();
    void (async () => {
      try { publish((await api.listModels?.())?.models.map(model => ({ id: model.id, family: model.id, source: "api" as const })) ?? []); }
      catch { /* The ChatGPT catalog can still be used independently. */ }
      finally { settled(); }
    })();
    return () => { active = false; };
  }, []);
  const execute = async (action: "send" | "status" | "recover") => {
    if (inFlight.current || !selected || (action === "send" && (jobId || !prompt.trim()))) return;
    userSelected.current = true;
    inFlight.current = true; setBusy(true); setError(false);
    try {
      const api = desktopApi();
      if (selected.source === "api") {
        if (!api.sendModelText) throw new Error("Unavailable");
        setAnswer((await api.sendModelText(selected.id, prompt)).text);
      } else {
        const id = jobId ?? `desktop-${crypto.randomUUID()}`;
        setJobId(id);
        const result = action === "send" ? await api.invokeTool<ConversationReceipt>("conversations.create", { jobId: id, prompt, model: selected.id }) :
          await api.invokeTool<ConversationReceipt>(action === "status" ? "conversations.create_status" : "conversations.create_recover", { jobId: id });
        if (result.jobId !== id) throw new Error("Unexpected job receipt");
        setReceipt(result);
      }
    } catch { setError(true); }
    finally { inFlight.current = false; setBusy(false); }
  };
  const url = receipt ? completedConversation(receipt) : null;
  return <Dialog title={t("conversation.new")} isOpen={isOpen} onOpenChange={open => { if (!open) onClose(!!url || answer !== undefined); }} isDismissable={!busy} className="conversation-composer">
    <div className="conversation-input">
      <TextArea label={t("conversation.prompt")} labelHidden placeholder={t("conversation.placeholder")} value={prompt} onChange={setPrompt}
        rows={3} autoFocus isDisabled={busy || !!jobId || answer !== undefined}/>
      <div className="conversation-toolbar">
        <ConversationModelPicker models={models} selected={selected} onChange={model => { userSelected.current = true; setSelected(model); }} disabled={busy || !!jobId || answer !== undefined}/>
        <IconButton icon="arrow-up" label={t(busy ? "conversation.sending" : "conversation.send")} isDisabled={busy || !selected || !prompt.trim() || !!jobId || answer !== undefined}
          onPress={() => { void execute("send"); }}/>
      </div>
    </div>
    <p className="conversation-note" role="status">{t(loading && !models.length ? "conversation.loading" : error && !jobId ? "conversation.unavailable" : !models.length ? "conversation.unavailable" : selected?.source === "chatgpt" ? "conversation.registry" : "conversation.model")}</p>
    {jobId && <div className="conversation-result" aria-live="polite">
      {url ? <><a href={url} target="_blank" rel="noreferrer">{t("conversation.open")}</a>
        <p>{url}</p><Button onPress={() => { void copyText(url).then(setCopied); }}>{t(copied ? "conversation.copied" : "conversation.copy")}</Button></> : <>
        <p>{t(error ? "conversation.failed" : "conversation.pending")}</p>
        {receipt && <p>{receipt.status}: {receipt.message}</p>}
        <Button isDisabled={busy} onPress={() => { void execute("status"); }}>{t("conversation.check")}</Button>
        <Button isDisabled={busy} onPress={() => { void execute("recover"); }}>{t("conversation.recover")}</Button>
      </>}
    </div>}
    {answer !== undefined && <div className="conversation-result" aria-live="polite">{answer}</div>}
    {error && selected?.source === "api" && <p role="alert">{t("conversation.unavailable")}</p>}
  </Dialog>;
}
