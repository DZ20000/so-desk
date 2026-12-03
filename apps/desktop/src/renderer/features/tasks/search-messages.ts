import { defineMessages } from "../../i18n/index.js";

const catalog = defineMessages({
  "search.failed": { en: "History search failed. Refresh, or retry after the runtime is updated.", "zh-CN": "历史搜索未能完成。请刷新，或在运行时更新后重试。" },
  "search.scope": { en: "Search includes archived tasks and retained messages. Related results show which words were found.", "zh-CN": "搜索包含归档任务和保留的历史消息。相关结果会标明实际命中与缺少的词。" },
  "search.literal": { en: "Keywords matched", "zh-CN": "关键词完整命中" },
  "search.related": { en: "Related result", "zh-CN": "相关结果" },
  "search.matched": { en: "Matched: {terms}", "zh-CN": "命中：{terms}" },
  "search.missing": { en: "Not found: {terms}", "zh-CN": "未命中：{terms}" },
  "search.title": { en: "Task title", "zh-CN": "任务标题" },
  "search.summary": { en: "Task summary", "zh-CN": "任务摘要" },
  "search.message": { en: "History message", "zh-CN": "历史消息" },
  "search.mergedMessage": { en: "Merged source message", "zh-CN": "合并来源的历史消息" },
  "search.more": { en: "Load more matches", "zh-CN": "加载更多匹配" },
  "search.count": { en: "Showing {visible} · {loaded} of {total} matches loaded", "zh-CN": "显示 {visible} 项 · 已加载 {loaded} / {total} 项匹配" },
});
export const useTaskSearchT = catalog.useT;
