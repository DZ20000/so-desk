import { defineMessages } from "../../i18n/index.js";
const catalog = defineMessages({
  "conversation.new": { en: "New conversation", "zh-CN": "新建对话" },
  "conversation.prompt": { en: "First message", "zh-CN": "第一条消息" },
  "conversation.placeholder": { en: "Type your first message…", "zh-CN": "输入第一条消息…" },
  "conversation.model": { en: "Model and effort", "zh-CN": "模型与档位" },
  "conversation.high": { en: "High", "zh-CN": "高" },
  "conversation.xhigh": { en: "Extra high", "zh-CN": "极高" },
  "conversation.noModels": { en: "No models available", "zh-CN": "暂无可选模型" },
  "conversation.loading": { en: "Loading models…", "zh-CN": "正在读取模型…" },
  "conversation.unavailable": { en: "Conversation provider is not configured or available.", "zh-CN": "对话服务尚未配置或暂不可用。" },
  "conversation.registry": { en: "Model options come from the provider registry; account availability is not verified.", "zh-CN": "模型选项来自服务目录，尚未核验当前账号的可用性。" },
  "conversation.send": { en: "Send", "zh-CN": "发送" },
  "conversation.sending": { en: "Sending…", "zh-CN": "正在发送…" },
  "conversation.check": { en: "Check progress", "zh-CN": "查看进度" },
  "conversation.recover": { en: "Recover this request", "zh-CN": "恢复此请求" },
  "conversation.pending": { en: "Request pending. Check this request before sending another.", "zh-CN": "请求尚未确认完成，可查看此请求的进度。" },
  "conversation.failed": { en: "Could not confirm the result. The same request is kept for checking or recovery.", "zh-CN": "尚无法确认结果，已保留同一请求供查询或恢复。" },
  "conversation.open": { en: "Open created conversation", "zh-CN": "打开已创建的对话" },
  "conversation.copy": { en: "Copy conversation link", "zh-CN": "复制对话链接" },
  "conversation.copied": { en: "Link copied", "zh-CN": "链接已复制" },
});
export const useConversationT = catalog.useT;
