/** 合成的示例快照：测试、说明文档的例子和本地演示共用。全部是虚构内容。 */

/** 协议的最小示例。 */
export const MINIMAL_SNAPSHOT = {
  schema_version: 1,
  projects: [{ id: 'demo-alpha', name: '示例项目', stage: '验证', summary: '界面验证通过', next: '检查报表' }],
  tasks: [
    { id: 'task-A', project_id: 'demo-alpha', title: '报表核验', state: 'reviewing', summary: '等待复核', next: '检查报表', updated_at: '2026-01-15T09:56:00+08:00' },
  ],
  events: [
    { id: 'event-A', project_id: 'demo-alpha', task_id: 'task-A', kind: 'result', at: '2026-01-15T09:56:00+08:00', title: '界面验证通过', detail: '测试记录已核实' },
  ],
  decisions: [],
  commitments: [],
  agenda: [],
  actions: [],
  health: { state: 'ok', issues: [] },
};

/** 每一节都有内容的示例。 */
export const FULL_SNAPSHOT = {
  schema_version: 1,
  projects: [
    {
      id: 'photo-archive',
      name: '家庭照片归档',
      stage: '迁移',
      summary: '2019 年以前的照片已全部搬到新硬盘，抽查 200 张都能打开。',
      next: '搬 2020 年之后的，搬完再核对一遍总数。',
      owner: '整理助手',
      due_at: '2026-01-31T18:00:00+08:00',
      links: [{ label: '目录说明', url: 'https://example.com/photos/readme' }],
    },
    { id: 'blog-redesign', name: '博客改版', stage: '试用', summary: '新首页已经可以预览，手机上的目录还会挡住标题。', next: '修好目录遮挡后请你看一遍。', owner: '前端助手' },
    { id: 'garden-sensor', name: '阳台传感器', stage: '等配件', summary: '湿度探头坏了一个，补货已经下单。', next: '收到配件后更换并校准。' },
  ],
  tasks: [
    { id: 'photo-copy', project_id: 'photo-archive', title: '搬 2020–2023 年的照片', state: 'running', owner: '整理助手', summary: '已搬 3 个文件夹，还剩 5 个。', next: '继续搬 2021 年的', updated_at: '2026-01-15T09:40:00+08:00' },
    {
      id: 'photo-verify',
      project_id: 'photo-archive',
      title: '核对照片总数',
      state: 'discovered',
      blocked_by: ['photo-copy'],
      summary: '要等照片全部搬完才能数。',
      updated_at: '2026-01-15T08:00:00+08:00',
    },
    {
      id: 'blog-toc',
      project_id: 'blog-redesign',
      title: '修手机上的目录遮挡',
      state: 'rework',
      owner: '前端助手',
      summary: '第一版改完后横屏仍会挡住。',
      next: '改成点开才显示',
      updated_at: '2026-01-15T09:55:00+08:00',
      evidence: [{ label: '截图对比', url: 'https://example.com/blog/toc' }],
    },
    { id: 'blog-home', project_id: 'blog-redesign', title: '新首页', state: 'done', summary: '已上预览地址。', updated_at: '2026-01-14T20:10:00+08:00' },
    {
      id: 'garden-probe',
      project_id: 'garden-sensor',
      title: '更换湿度探头',
      state: 'waiting',
      waiting_for: '卖家发货，预计 1 月 18 日到',
      next_check_at: '2026-01-18T10:00:00+08:00',
      updated_at: '2026-01-14T11:00:00+08:00',
    },
    { id: 'loose-domain', project_id: null, title: '给旧域名续费', state: 'needs_you', summary: '月底到期，要用你的账号付款。', due_at: '2026-01-30T23:59:00+08:00', updated_at: '2026-01-15T07:30:00+08:00' },
  ],
  events: [
    { id: 'ev-5', project_id: 'blog-redesign', task_id: 'blog-toc', kind: 'blocker', at: '2026-01-15T09:55:00+08:00', title: '目录在横屏时仍挡住标题', detail: '第一版只处理了竖屏。' },
    { id: 'ev-4', project_id: 'photo-archive', task_id: 'photo-copy', kind: 'progress', at: '2026-01-15T09:40:00+08:00', title: '2020 年的照片搬完', detail: '共 1,204 张。' },
    { id: 'ev-3', project_id: 'photo-archive', kind: 'correction', at: '2026-01-15T09:10:00+08:00', title: '更正：2018 年少算了一个文件夹', detail: '已补搬，总数加 36 张。' },
    { id: 'ev-2', project_id: 'blog-redesign', task_id: 'blog-home', kind: 'result', at: '2026-01-14T20:10:00+08:00', title: '新首页可以预览', links: [{ label: '预览', url: 'https://example.com/blog/preview' }] },
    { id: 'ev-1', project_id: 'garden-sensor', task_id: 'garden-probe', kind: 'progress', at: '2026-01-14T11:00:00+08:00', title: '湿度探头已下单' },
  ],
  decisions: [
    {
      id: 'dc-storage',
      project_id: 'photo-archive',
      title: '旧硬盘上的照片要不要删',
      at: '2026-01-15T09:00:00+08:00',
      summary: '新硬盘已有一份，旧硬盘快满了。',
      recommendation: '先留一个月，确认新硬盘没问题再删。',
      impact: '现在删能立刻腾出 400 GB；新硬盘要是坏了就没有第二份。',
      due_at: '2026-01-20T12:00:00+08:00',
      state: 'open',
      page: 'photo-storage',
    },
    { id: 'dc-font', project_id: 'blog-redesign', title: '正文用哪种字体', at: '2026-01-14T18:00:00+08:00', summary: '已定用系统字体。', state: 'decided' },
  ],
  commitments: [
    { id: 'cm-1', project_id: 'photo-archive', title: '月底前把 2019 年的相册发给家人', at: '2026-01-10T20:00:00+08:00', actor: '你', due_at: '2026-01-31T20:00:00+08:00', state: 'open', next: '相册整理好后提醒你发' },
  ],
  agenda: [
    { id: 'ag-1', project_id: 'blog-redesign', title: '一起看新首页', at: '2026-01-15T15:00:00+08:00', starts_at: '2026-01-15T15:00:00+08:00', ends_at: '2026-01-15T15:30:00+08:00', summary: '重点看手机上的目录。' },
    { id: 'ag-2', project_id: null, title: '域名续费提醒', starts_at: '2026-01-29T10:00:00+08:00' },
  ],
  actions: [
    {
      id: 'ac-1',
      project_id: 'blog-redesign',
      title: '回复了一条读者留言',
      kind: '回复留言',
      object: '《换主题的几个坑》下的提问',
      at: '2026-01-15T08:20:00+08:00',
      summary: '告诉对方旧主题的下载位置。',
      authority: '你允许助手回答博客上的使用问题',
      state: 'done',
      evidence: [{ label: '留言原文', url: 'https://example.com/blog/comments/88' }],
    },
  ],
  health: {
    state: 'warn',
    issues: ['日历接口昨晚超时两次，今早已恢复'],
    metrics: [{ label: '今天核对次数', value: 118 }],
    sources: [
      { id: 'tasks', label: '任务清单', state: 'ok', checked_at: '2026-01-15T10:00:00+08:00', sections: ['projects', 'tasks', 'events'] },
      { id: 'calendar', label: '日历', state: 'ok', checked_at: '2026-01-15T10:00:00+08:00', sections: ['agenda', 'commitments'] },
    ],
  },
};
