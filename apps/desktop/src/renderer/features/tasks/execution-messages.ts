import { defineMessages } from "../../i18n/index.js";

export const taskExecutionMessages = defineMessages({
  "tasks.execution.running": { en: "Working", "zh-CN": "正在工作" },
  "tasks.execution.observed": { en: "Observed work {duration}", "zh-CN": "已观察工作 {duration}" },
  "tasks.execution.native": { en: "This turn {duration}", "zh-CN": "本轮运行 {duration}" },
  "tasks.execution.observedOrigin": { en: "Timed from the first confirmed tool activity at {time}; the native Chat turn start is unavailable. Heartbeats alone cannot start or resume timing.", "zh-CN": "从首次确认的工具活动 {time} 起计时；尚未取得原生 Chat 轮次起点。心跳不能单独启动或恢复计时。" },
  "tasks.execution.nativeOrigin": { en: "Timed from the verified native turn start at {time}.", "zh-CN": "从已核实的原生轮次起点 {time} 计时。" },
  "tasks.execution.observedShort": { en: "from first tool activity", "zh-CN": "从首次工具活动计时" },
  "tasks.execution.nativeShort": { en: "verified native turn", "zh-CN": "已核实原生轮次" },
  "tasks.execution.paused": { en: "Paused", "zh-CN": "已暂停" },
  "tasks.execution.offline": { en: "Offline", "zh-CN": "已离线" },
  "tasks.execution.unconfirmed": { en: "Work not confirmed", "zh-CN": "未确认运行" },
  "tasks.execution.finished": { en: "Turn ended", "zh-CN": "本轮结束" },
  "tasks.execution.resumable": { en: "Conversation available", "zh-CN": "可继续对话" },
  "tasks.execution.noEvidence": { en: "No current execution evidence", "zh-CN": "尚无本轮运行证据" },
  "tasks.execution.retained": { en: "Elapsed time retained", "zh-CN": "耗时已保留" },
  "tasks.execution.expired": { en: "No work observation within 5 minutes; timing is frozen until actual work is confirmed.", "zh-CN": "5 分钟内没有工作活动证据；计时已冻结，等待确认实际工作。" },
  "tasks.execution.confirmed": { en: "Recent tool activity confirmed", "zh-CN": "最近工具活动已确认" },
});
export const useTaskExecutionT = taskExecutionMessages.useT;
