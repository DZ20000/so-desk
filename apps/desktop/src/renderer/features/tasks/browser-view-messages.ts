import { defineMessages } from "../../i18n/index.js";

const catalog = defineMessages({
  "browser.recent": { en: "Recent 3 days", "zh-CN": "最近 3 天" },
  "browser.all": { en: "All", "zh-CN": "全部" },
  "browser.collapsed": { en: "Collapsed · {count}", "zh-CN": "已收起 · {count}" },
  "browser.filters": { en: "Filters", "zh-CN": "筛选" },
  "browser.today": { en: "Today", "zh-CN": "今天" },
  "browser.yesterday": { en: "Yesterday", "zh-CN": "昨天" },
  "browser.unknownDate": { en: "Update time unavailable", "zh-CN": "未提供更新时间" },
  "browser.recentCount": { en: "{visible} in the last 3 days · {total} total", "zh-CN": "最近 3 天 · {visible} 项 / 全部 {total} 项" },
  "browser.count": { en: "{visible} shown · {total} total", "zh-CN": "显示 {visible} 项 / 全部 {total} 项" },
  "browser.recentEmpty": { en: "No updates in the last 3 days", "zh-CN": "最近 3 天没有任务更新" },
  "browser.browseAll": { en: "Browse all tasks", "zh-CN": "查看全部任务" },
});
export const useBrowserViewT = catalog.useT;
