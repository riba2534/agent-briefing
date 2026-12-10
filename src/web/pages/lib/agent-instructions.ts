/** 去掉站点地址末尾的 /，避免拼出 //agent-guide.md。 */
export function trimBaseUrl(publicUrl: string): string {
  return publicUrl.trim().replace(/\/+$/, '');
}

/** 新建 key 后弹窗里「交给 Agent 的说明」（文本见 CONTRACT.md 第 5 节；第二句区分方案和汇报，第三句说事项和展示页）。 */
export function agentInstructions(publicUrl: string, secret: string): string {
  const base = trimBaseUrl(publicUrl);
  return [
    '你可以用 Agent Briefing 把要给我看的方案和汇报做成网页。',
    '需要我拍板的发方案；只是汇报进展和结果的发汇报（front matter 写 type: report），汇报发完不用等我看。',
    '一件持续推进的事发成事项（front matter 写 type: item）并一直更新，定时刷新的摘要发成展示页（type: display），它们显示在空间的看板上。',
    `地址：${base}`,
    `API key：${secret}`,
    '（放进环境变量 BRIEFING_KEY，不要写进代码仓库）',
    `先读使用说明：curl -s ${base}/agent-guide.md`,
  ].join('\n');
}
