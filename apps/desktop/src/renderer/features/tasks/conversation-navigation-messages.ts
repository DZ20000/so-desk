import { defineMessages } from "../../i18n/index.js";

export const conversationNavigationMessages = defineMessages({
  "tasks.navigation.finding": { en: "Finding a waiting message…", "zh-CN": "正在查找待确认消息…" },
  "tasks.navigation.more": { en: "No waiting message was found in this section. Continue through earlier history.", "zh-CN": "这一段历史中未找到待确认消息，可继续查找更早的记录。" },
  "tasks.navigation.continue": { en: "Continue looking", "zh-CN": "继续查找" },
  "tasks.navigation.failed": { en: "Earlier messages could not be read. Your saved messages are unchanged.", "zh-CN": "没能读取更早的消息，已保存的记录仍保留。" },
  "tasks.navigation.none": { en: "No waiting message was found in the available history. Refresh the receipt state.", "zh-CN": "当前可用历史中没有找到待确认消息，请刷新回执状态。" },
  "tasks.navigation.refresh": { en: "Refresh receipt state", "zh-CN": "刷新回执状态" },
  "tasks.navigation.retry": { en: "Try again", "zh-CN": "重试" },
});
export const useConversationNavigationT = conversationNavigationMessages.useT;
