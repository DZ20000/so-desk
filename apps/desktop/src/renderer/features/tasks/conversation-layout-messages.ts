import { defineMessages } from "../../i18n/index.js";

export const conversationLayoutMessages = defineMessages({
  "tasks.compare.title": { en: "Choose tasks to view side by side", "zh-CN": "选择并排任务" },
  "tasks.compare.current": { en: "Current task", "zh-CN": "当前任务" },
  "tasks.compare.other": { en: "Other task", "zh-CN": "另一项任务" },
  "tasks.compare.choose": { en: "Choose a task", "zh-CN": "选择任务" },
  "tasks.compare.search": { en: "Find a task or project", "zh-CN": "查找任务或项目" },
  "tasks.compare.start": { en: "View side by side", "zh-CN": "开始并排" },
  "tasks.compare.cancel": { en: "Cancel", "zh-CN": "取消" },
  "tasks.compare.description": { en: "Both tasks stay in this page. In a narrow window, switch between them without losing drafts or your reading position.", "zh-CN": "两个任务将显示在同一页面。窄窗可切换任务，草稿和阅读位置会保留。" },
  "tasks.compare.visible": { en: "Visible task", "zh-CN": "显示的任务" },
  "tasks.compare.viewing": { en: "Side by side", "zh-CN": "并排查看" },
  "tasks.compare.close": { en: "End split view", "zh-CN": "结束并排" },
  "tasks.compare.failed": { en: "The task list could not be refreshed.", "zh-CN": "未能刷新任务列表。" },
  "tasks.compare.retry": { en: "Refresh", "zh-CN": "刷新" },
  "tasks.companion.switch": { en: "Switch task", "zh-CN": "切换任务" },
  "tasks.companion.counts": { en: "{current} active · {attention} needs you", "zh-CN": "正在处理 {current} · 待我处理 {attention}" },
  "tasks.companion.current": { en: "Active", "zh-CN": "正在处理" },
  "tasks.companion.attention": { en: "Needs you", "zh-CN": "待我处理" },
  "tasks.companion.open": { en: "Open conversation", "zh-CN": "当前对话" },
  "tasks.companion.unassigned": { en: "Unassigned", "zh-CN": "未分配 Agent" },
  "tasks.companion.loading": { en: "Loading task…", "zh-CN": "正在读取任务…" },
  "tasks.composer.recipient": { en: "To {name}", "zh-CN": "发给 {name}" },
  "tasks.composer.noRecipient": { en: "Add a message to this task", "zh-CN": "给当前任务留言" },
  "tasks.plan.reportedProgress": { en: "Agent-reported progress: {current}/{total}", "zh-CN": "Agent 报告的进度：{current}/{total}" },
});
export const useConversationLayoutT = conversationLayoutMessages.useT;
