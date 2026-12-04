/** 去掉站点地址末尾的 /，避免拼出 //agent-guide.md。 */
export function trimBaseUrl(publicUrl: string): string {
  return publicUrl.trim().replace(/\/+$/, '');
}

/** 新建 key 后弹窗里「交给 Agent 的说明」（文本见 CONTRACT.md 第 5 节）。 */
export function agentInstructions(publicUrl: string, secret: string): string {
  const base = trimBaseUrl(publicUrl);
  return [
    '你可以用 Agent Briefing 把需要我批阅的方案做成网页。',
    `地址：${base}`,
    `API key：${secret}`,
    '（放进环境变量 BRIEFING_KEY，不要写进代码仓库）',
    `先读使用说明：curl -s ${base}/agent-guide.md`,
  ].join('\n');
}
