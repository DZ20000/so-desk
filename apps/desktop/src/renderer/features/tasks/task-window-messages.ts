import { defineMessages } from "../../i18n/index.js";
const messages = defineMessages({
  "taskWindow.open": { en: "Separate window", "zh-CN": "独立窗口" },
  "taskWindow.beside": { en: "Side by side", "zh-CN": "并排" },
  "taskWindow.workbench": { en: "Open in workbench", "zh-CN": "在工作台打开" },
  "taskWindow.failed": { en: "The task window could not be opened. Your conversation and draft are kept.", "zh-CN": "未能打开任务窗口，对话和草稿仍保留。" },
  "taskWindow.returnFailed": { en: "The workbench could not be opened. This conversation remains available.", "zh-CN": "未能打开工作台，当前对话仍可使用。" },
});
export const useTaskWindowT = messages.useT;
