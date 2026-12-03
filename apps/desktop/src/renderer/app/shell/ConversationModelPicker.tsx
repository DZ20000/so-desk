import { useState, type ReactElement } from "react";
import { Button, Menu, MenuItem, MenuTrigger, Popover, SubmenuTrigger } from "react-aria-components";
import { Icon } from "../../ui/index.js";
import { useConversationT } from "./conversation-messages.js";
import { conversationModelKey, type ConversationModel } from "./conversation-models.js";

export function ConversationModelPicker({ models, selected, onChange, disabled }: {
  readonly models: readonly ConversationModel[];
  readonly selected: ConversationModel | undefined;
  readonly onChange: (model: ConversationModel) => void;
  readonly disabled: boolean;
}): ReactElement {
  const t = useConversationT();
  const [open, setOpen] = useState(false);
  const effort = (value: string) => value === "high" ? t("conversation.high") : value === "xhigh" ? t("conversation.xhigh") : "Pro";
  const baseLabel = (model: ConversationModel) => model.family.match(/^\d/) ? `GPT-${model.family}` : model.family;
  const label = (model: ConversationModel) => baseLabel(model) + (models.some(other => other.source !== model.source && baseLabel(other) === baseLabel(model)) ? ` · ${model.source === "chatgpt" ? "ChatGPT" : "API"}` : "");
  const familyKey = (model: ConversationModel) => JSON.stringify([model.source, model.family]);
  const families = [...new Set(models.map(familyKey))];
  const choose = (model: ConversationModel) => { onChange(model); setOpen(false); };
  return <MenuTrigger isOpen={open} onOpenChange={setOpen}>
    <Button className="sv-button conversation-model-trigger" isDisabled={disabled || !models.length}
      aria-label={t("conversation.model")}>
      <span className="sv-button-label">{selected ? label(selected) + (selected.effort ? " · " + effort(selected.effort) : "") : t("conversation.noModels")}</span>
      <Icon name="chevron-down"/>
    </Button>
    <Popover className="sv-popover sv-menu-popover" placement="top start" offset={4}>
      <Menu className="sv-menu conversation-model-menu" aria-label={t("conversation.model")}>
        {families.map(family => {
          const variants = models.filter(model => familyKey(model) === family);
          const first = variants[0]!;
          return first.effort ? <SubmenuTrigger key={family}>
            <MenuItem id={family} textValue={label(first)} className="sv-menu-item">{label(first)}<Icon name="chevron-right" className="shell-action-chevron"/></MenuItem>
            <Popover className="sv-popover sv-menu-popover" placement="end top" offset={6}>
              <Menu className="sv-menu conversation-effort-menu" aria-label={label(first)}>
                {variants.map(model => <MenuItem key={conversationModelKey(model)} id={conversationModelKey(model)} textValue={effort(model.effort!)}
                  className="sv-menu-item" onAction={() => choose(model)}>
                  {effort(model.effort!)}{selected && conversationModelKey(selected) === conversationModelKey(model) && <Icon name="check" className="shell-action-chevron"/>}
                </MenuItem>)}
              </Menu>
            </Popover>
          </SubmenuTrigger> : <MenuItem key={family} id={conversationModelKey(first)} className="sv-menu-item" onAction={() => choose(first)}>{label(first)}</MenuItem>;
        })}
      </Menu>
    </Popover>
  </MenuTrigger>;
}
