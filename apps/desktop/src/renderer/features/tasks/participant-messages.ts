import { defineMessages } from "../../i18n/index.js";

export const participantMessages = defineMessages({
  "tasks.participants.title": { en: "Contributors · {count}", "zh-CN": "协作成员 · {count}" },
  "tasks.participants.description": { en: "Each contributor signs their own messages and acknowledges them separately. The owner manages the overall task.", "zh-CN": "每位成员独立署名与确认消息；总任务仍由负责人管理。" },
  "tasks.participants.unassigned": { en: "No assignment recorded", "zh-CN": "尚未记录分工" },
  "tasks.participants.reported": { en: "Member reports: {status}", "zh-CN": "成员报告：{status}" },
  "tasks.participants.pending": { en: "No access to this task has been granted yet", "zh-CN": "尚未获得本任务访问权限" },
  "tasks.participants.inactive": { en: "This session no longer has access", "zh-CN": "此会话目前没有访问权限" },
  "tasks.participants.state.requested": { en: "Awaiting owner authorization", "zh-CN": "待负责人授权" },
  "tasks.participants.state.active": { en: "Authorized", "zh-CN": "已授权" },
  "tasks.participants.state.revoked": { en: "Revoked", "zh-CN": "已撤销" },
  "tasks.participants.state.closed": { en: "Session ended", "zh-CN": "会话已结束" },
  "tasks.participants.state.expired": { en: "Session expired", "zh-CN": "会话已离线" },
  "tasks.participants.work.assigned": { en: "Assigned", "zh-CN": "已分工" },
  "tasks.participants.work.working": { en: "In progress", "zh-CN": "进行中" },
  "tasks.participants.work.blocked": { en: "Blocked", "zh-CN": "遇到阻碍" },
  "tasks.participants.work.done": { en: "Completed", "zh-CN": "已完成" },
});

export const useParticipantT = participantMessages.useT;
