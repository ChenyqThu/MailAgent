/** 已点删除、还在撤销窗口里的 Agent（见 useDeferredDeleteAgent）。`useReportConfig` 统一过滤。
 *  单独成文件：不少测试整个替换 `./hooks`，从那里取会拿到 undefined。 */
export const AGENT_HIDE_SCOPE = 'report-agent'

/** 已点删除、还在撤销窗口里的报告（见 useDeferredDeleteReport）。列表类的查询都要过滤。 */
export const REPORT_HIDE_SCOPE = 'report'
