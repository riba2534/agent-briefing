/**
 * /openapi.json：OpenAPI 3.1 描述 Agent API 的各个接口、Bearer 鉴权和统一的错误格式；页面分方案和汇报两类，
 * Agent 不发新版本时可以写回复和进展（notes）。工作台（dashboards）另有快照和自定义视图的接口，枚举和条数上限取自 shared/dashboard。
 */
import { DASHBOARD_SCHEMA_VERSION, DASHBOARD_SECTIONS, DUE_BASES, DUE_PRECISIONS, HEALTH_STATES, OPTIONAL_SECTIONS, TASK_STATES, VERIFICATION_LABEL, WAITING_KINDS } from '../../shared/dashboard/types';
import { ALSO_MAX, ID_MAX, LINKS_MAX, RANK_MAX, SECTION_MAX, TEXT_MAX, TITLE_MAX } from '../../shared/dashboard/validate';

type Schema = Record<string, unknown>;

const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
const str = (description?: string): Schema => (description ? { type: 'string', description } : { type: 'string' });
const nullable = (s: Schema): Schema => ({ anyOf: [s, { type: 'null' }] });
const strArray: Schema = { type: 'array', items: { type: 'string' } };

const next = str('一句话说明下一步该做什么');
const verdictEnum = ['approve', 'revise', 'reject', 'not_mine', 'on_hold', 'acknowledged', 'partial'];
const verdictText =
  'approve 同意 / revise 要求修改 / reject 否决 / not_mine 不归我管，别跟了（停止跟进，归档页面）/ on_hold 先放着（现在不做也不催，等用户或实质变化）；' +
  '这一版是汇报（type: report）时是 acknowledged（已阅）；partial 不是用户选的结论：用户按题提交、只交了一部分题，整页还没有结论，返回里多按题提交的字段（只照 decisions 里的题做，undecided 里的继续等，见说明文档 #partial）。' +
  'not_mine、on_hold、partial 是后加的，具体怎么做看响应里的 next';
const batchProp = {
  type: 'integer',
  description: '只在这一版用户按题提交过时出现：这一版的第几批（整页结论算最后一批），每次有新的可取结果都会变；定时扫列表时按 slug + version + batch 去重（说明文档 #many-pages）',
};

/** 快照里的文字、时间；都可以不写或写 null。 */
const snapText = (description: string, max: number = TEXT_MAX): Schema => nullable({ type: 'string', maxLength: max, description });
const snapTime = (description: string): Schema => nullable({ type: 'string', format: 'date-time', description: `${description}，要带时区` });
const snapId: Schema = { type: 'string', minLength: 1, maxLength: ID_MAX, description: '稳定的编号，同一节里不能重复，前后不能有空白' };
const snapTitle: Schema = { type: 'string', minLength: 1, maxLength: TITLE_MAX };
const snapLinkList: Schema = { type: 'array', maxItems: LINKS_MAX, items: ref('DashboardLink') };
const snapLinks = { links: snapLinkList, evidence: snapLinkList };
const snapWord = (words: readonly string[], description: string): Schema => nullable({ type: 'string', enum: [...words], description });
/** 任务和待决定这几节都能写的两个截止。precision、basis 只有写了对应的时间才有用。 */
const snapDeadlines = {
  due_at: snapTime('业务上的截止时间'),
  due_precision: snapWord(DUE_PRECISIONS, 'due_at 准到哪一级：day 只有日期，页面不显示钟点，北京时间那一天过完才算逾期；不写按 minute'),
  due_basis: snapWord(DUE_BASES, 'due_at 从哪来：stated 来源里写明的，estimated 估的（页面标「预计」）'),
  decision_due_at: snapTime('最晚什么时候要用户决定；和 due_at 分开写'),
  decision_due_precision: snapWord(DUE_PRECISIONS, 'decision_due_at 准到哪一级，同 due_precision'),
  decision_due_basis: snapWord(DUE_BASES, 'decision_due_at 从哪来，同 due_basis'),
};
const snapAlso: Schema = nullable({ ...strArray, maxItems: ALSO_MAX, description: '还和哪些项目有关：项目 id 的列表。只在 project_id 那个项目里计数，别的项目里列成「相关」' });
/** 待决定、承诺、日程、自动代办、效果验证共用的字段。 */
const snapEntry = {
  id: snapId,
  title: snapTitle,
  project_id: snapText('属于哪个项目；不写是独立事项', ID_MAX),
  task_id: snapText('相关的任务', ID_MAX),
  at: snapTime('什么时候的事'),
  summary: snapText('补充说明；待决定写现在能核实的事实'),
  state: snapText(
    `一个短词；done、decided、approved、rejected、resolved、closed、canceled、archived、fulfilled、expired、effective 算已经了结。效果验证用 ${Object.keys(VERIFICATION_LABEL).join('、')}`,
    40,
  ),
  next: snapText('下一步；待决定写定了以后做什么'),
  actor: snapText('谁做的、谁答应的', 200),
  ...snapDeadlines,
  question: snapText('待决定：原问题。写了就当标题显示，title 退成「关于哪件事」'),
  recommendation: snapText('待决定：建议怎么定'),
  reason: snapText('待决定：为什么这样建议；没有建议时写为什么还给不出、缺什么'),
  previous_recommendation: snapText('待决定：建议变过时，上一次建议的是什么；写了页面就标「建议变了」'),
  change_reason: snapText('待决定：建议为什么变'),
  impact: snapText('待决定：定或不定会怎样'),
  priority_rank: nullable({ type: 'integer', minimum: 1, maximum: RANK_MAX, description: '待决定：先看哪件，小的在前。页面照它排，不重算' }),
  is_focus: nullable({ type: 'boolean', description: '待决定：这一期选出来的重点' }),
  next_check_at: snapTime('下次内部复查；不是截止，不参与排序'),
  also: snapAlso,
  page: snapText('待决定：去哪一页处理（本空间页面的 slug 或 id）', 200),
  starts_at: snapTime('日程：开始时间'),
  ends_at: snapTime('日程：结束时间'),
  kind: snapText('自动代办：类型，例如「回复留言」', 40),
  object: snapText('自动代办：对什么做的', TITLE_MAX),
  authority: snapText('自动代办：依据哪条授权'),
  ...snapLinks,
};

function json(schema: Schema, description: string) {
  return { description, content: { 'application/json': { schema } } };
}

export function openApiDocument(publicUrl: string): Record<string, unknown> {
  const guide = `${publicUrl}/agent-guide.md`;
  const refParam = {
    name: 'ref',
    in: 'path',
    required: true,
    description: '页面 id（pg_ 开头）或 slug',
    schema: { type: 'string' },
  };
  const versionParam = {
    name: 'version',
    in: 'query',
    required: false,
    description: '版本号，默认当前版本',
    schema: { type: 'integer', minimum: 1 },
  };
  const dryRunParam = {
    name: 'dry_run',
    in: 'query',
    required: false,
    description: 'true 时只校验，不写库',
    schema: { type: 'boolean', default: false },
  };
  const dashboardParam = {
    name: 'slug',
    in: 'path',
    required: true,
    description: '工作台的标识；没有特别要求就用 work-progress',
    schema: { type: 'string', default: 'work-progress' },
  };
  const publishBody = {
    required: true,
    description:
      'Markdown 原文（front matter + 正文 + decision 代码块），或 JSON 信封。front matter 写 type: report 是汇报（不能有 decision 代码块）。' +
      '可以用 Content-Encoding: gzip，解压后最多 1 MiB（内联图片也算在内）。',
    content: {
      'text/markdown': { schema: { type: 'string' } },
      'text/plain': { schema: { type: 'string' } },
      'application/json': { schema: ref('PublishEnvelope') },
    },
  };

  const errorCodes = [400, 401, 404, 409, 413, 415, 429];
  const errorText: Record<number, string> = {
    400:
      '请求或 Markdown 不合法（errors 一次列出全部问题），例如 invalid_front_matter、invalid_decision、decision_in_report（汇报里放了选择题）、' +
      'decision_in_live（事项、展示页里放了选择题）、type_change（方案、汇报和事项、展示页之间互换）、invalid_request；取时间线的页面不是事项：not_item。' +
      '关键数字块写错（invalid_metrics）、内联图片不合格（invalid_image）、图块写错（invalid_svg、invalid_chart、invalid_flow、invalid_timeline）、盒子写错（invalid_box、invalid_echarts）不拒收，只出现在成功响应的 warnings 里；' +
      'project、approval 里写错的子字段（ignored_field、unknown_field）和硬边界动作写了 executor: agent（owner_only）同样只是警告；' +
      '篇幅提醒（long_page、long_lead、many_decisions、long_decision、no_visual，见说明文档 #writing）同样只是警告。' +
      '工作台：快照写错 invalid_snapshot、unsupported_schema_version、unsafe_link、credential_in_data（field 是出错的位置，例如 checked_at、data.tasks[3].state），' +
      '后加的可选字段写错不拒收，只在 warnings 里给 ignored_value；核对时间比服务器晚 5 分钟以上 checked_at_in_future，自定义视图三段都是空的 empty_template',
    401: '缺少 key（missing_key）、key 无效（invalid_key）或已吊销（key_revoked）',
    404:
      '页面或版本不存在（page_not_found / version_not_found）；不属于这个 key 所在空间的页面也是 404。' +
      '写回复时要回复的总评或批注不存在：reply_target_not_found。没有这个工作台或还没发过快照：dashboard_not_found；自定义视图没有这一版：template_not_found',
    409: 'slug_taken、idempotency_conflict；事项、展示页已被用户归档时 PUT 返回 page_archived；回复和进展已满 100 条（too_many_notes），或要回复的总评、批注所在那一版的批阅还没取走（review_not_collected）；一个空间的工作台满 20 个（too_many_dashboards）',
    413: 'too_large：内容超过 1 MiB（按解压后计算，内联图片也算在内；有内联图片时错误信息里写图片张数、合计大小，line 指向最大的一张）；工作台快照同样是 1 MiB，自定义视图三段合计 512 KiB',
    415: 'unsupported_media_type：不支持的 Content-Type 或 Content-Encoding（写回复和进展、更新工作台只接受 application/json）',
    429: 'rate_limited（写操作每个 key 每分钟 60 次，含写回复和进展、更新工作台）或 too_many_waits（每个 key 同时最多 5 个等待）；带 Retry-After',
  };
  const errors = (...codes: number[]) => Object.fromEntries(codes.map((c) => [String(c), { $ref: `#/components/responses/E${c}` }]));

  return {
    openapi: '3.1.0',
    info: {
      title: 'Agent Briefing Agent API',
      version: '1',
      description:
        'Agent 用 API key 把 Markdown 发布成网页，用户在网页上批阅，Agent 再取回结果。页面分四类：方案（默认）由用户作答并给出结论；' +
        '汇报（front matter 写 type: report）用户看完点「已阅」，Agent 发完不用等；事项（type: item）和展示页（type: display）显示在空间的看板上，' +
        'Agent 用同一个 slug 原地更新，不批阅。另有工作台（dashboards）：Agent 定时发一份所有项目进展的 JSON 快照，只展示、不批阅。' +
        `每个成功响应都带 next 字段。完整说明：${guide}`,
    },
    servers: [{ url: publicUrl }],
    externalDocs: { description: '给 Agent 的使用说明', url: guide },
    security: [{ bearerAuth: [] }],
    paths: {
      '/agent-guide.md': {
        get: {
          operationId: 'getAgentGuide',
          summary: '给 Agent 的使用说明（Markdown）',
          security: [],
          responses: { '200': { description: '说明文档', content: { 'text/markdown': { schema: { type: 'string' } } } } },
        },
      },
      '/llms.txt': {
        get: {
          operationId: 'getLlmsTxt',
          summary: '索引',
          security: [],
          responses: { '200': { description: '索引', content: { 'text/plain': { schema: { type: 'string' } } } } },
        },
      },
      '/openapi.json': {
        get: {
          operationId: 'getOpenApi',
          summary: '本文档',
          security: [],
          responses: { '200': json({ type: 'object' }, 'OpenAPI 文档') },
        },
      },
      '/api/v1/me': {
        get: {
          operationId: 'getMe',
          summary: '这个 key 属于哪个空间',
          responses: { '200': json(ref('MeResponse'), '空间和 key 的信息'), ...errors(401) },
        },
      },
      '/api/v1/pages': {
        post: {
          operationId: 'createPage',
          summary: '建页面（或 dry_run 只校验）',
          description:
            '带 slug 且空间里已存在：内容相同返回 200 和 replayed: true，内容不同返回 409 slug_taken。不带 slug 时可以用 Idempotency-Key 头防重复创建（24 小时）。',
          parameters: [
            dryRunParam,
            {
              name: 'Idempotency-Key',
              in: 'header',
              required: false,
              description: '1–200 个字符；24 小时内同值同请求体原样重放，同值不同请求体 409 idempotency_conflict',
              schema: { type: 'string', minLength: 1, maxLength: 200 },
            },
          ],
          requestBody: publishBody,
          responses: {
            '201': json(ref('CreatePageResponse'), '已创建'),
            '200': json(ref('CreatePageResponse'), 'dry_run 校验通过，或同 slug 同内容的重放（replayed: true）'),
            ...errors(400, 401, 409, 413, 415, 429),
          },
        },
        get: {
          operationId: 'listPages',
          summary: '列页面（按创建时间倒序，游标翻页；排序不受状态变化影响）',
          parameters: [
            { name: 'path', in: 'query', required: false, description: '目录路径，例如 /基础设施；不传为整个空间', schema: { type: 'string' } },
            {
              name: 'recursive',
              in: 'query',
              required: false,
              description: '是否包含子目录；不传 path 时为 true，传了 path 时默认 false',
              schema: { type: 'boolean' },
            },
            {
              name: 'status',
              in: 'query',
              required: false,
              description: 'all（默认，不含已归档）；live 是未归档的事项和展示页，pending、reviewed、collected 不含它们',
              schema: { type: 'string', enum: ['all', 'pending', 'reviewed', 'collected', 'archived', 'live'], default: 'all' },
            },
            {
              name: 'type',
              in: 'query',
              required: false,
              description: 'plan 只列方案，report 只列汇报，item 只列事项，display 只列展示页（按当前版本的类型）；不传为全部',
              schema: { type: 'string', enum: ['plan', 'report', 'item', 'display'] },
            },
            { name: 'cursor', in: 'query', required: false, description: '上一页的 next_cursor', schema: { type: 'string' } },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: { '200': json(ref('ListPagesResponse'), '页面列表'), ...errors(400, 401) },
        },
      },
      '/api/v1/pages/{ref}': {
        put: {
          operationId: 'publishVersion',
          summary: '发布新版本（或 dry_run 只校验）',
          description:
            '内容和当前版本相同时不产生新版本（changed: false）。front matter 的 replies 写回上一版批注的回复；' +
            'changes 写一两句这一版改了什么（最多 300 字），显示在页面最上面，页面还会自动标出和上一版相比改过的章节和选择题。',
          parameters: [refParam, dryRunParam],
          requestBody: publishBody,
          responses: { '200': json(ref('PublishVersionResponse'), '已发布，或内容没变'), ...errors(400, 401, 404, 413, 415, 429) },
        },
        get: {
          operationId: 'getPage',
          summary: '页面状态',
          parameters: [refParam],
          responses: { '200': json(ref('PageStatusResponse'), '页面状态和当前版本的批阅状态'), ...errors(401, 404) },
        },
      },
      '/api/v1/pages/{ref}/review': {
        get: {
          operationId: 'getReview',
          summary: '取批阅结果（默认标记为已取走，peek=true 不标记）',
          description: '汇报不用挂着 wait 等：发完先做别的事，之后再不带 wait 取一次，看用户有没有留批注。汇报的 review.verdict 是 acknowledged，decisions 为空数组。',
          parameters: [
            refParam,
            {
              name: 'wait',
              in: 'query',
              required: false,
              description: '还没提交时最多等几秒（0–50，超过按 50）；期间用户一提交、或者页面被归档，就立即返回',
              schema: { type: 'integer', minimum: 0, maximum: 50, default: 0 },
            },
            versionParam,
            { name: 'peek', in: 'query', required: false, description: 'true 时只看不标记', schema: { type: 'boolean', default: false } },
          ],
          responses: {
            '200': json(
              { oneOf: [ref('ReviewResultResponse'), ref('ReviewPendingResponse'), ref('ReviewArchivedResponse'), ref('ReviewLiveResponse')] },
              'status 有四种：collected / reviewed 表示用户已提交，review 里是结果（已提交的结果在页面归档后照样返回）；' +
                'pending 表示还没提交，可以再调用继续等；archived 表示没有可取的结果且页面已归档，不会再有结果，不要再等或轮询，' +
                '需要推进时用 PUT 发布新版本（会自动取消归档）；live 表示这是事项或展示页，没有批阅结果，立即返回、不等待',
            ),
            ...errors(400, 401, 404, 429),
          },
        },
      },
      '/api/v1/folders': {
        get: {
          operationId: 'listFolders',
          summary: '目录树',
          parameters: [{ name: 'path', in: 'query', required: false, schema: { type: 'string', default: '/' } }],
          responses: { '200': json(ref('FoldersResponse'), '目录树'), ...errors(400, 401) },
        },
      },
      '/api/v1/pages/{ref}/source': {
        get: {
          operationId: 'getSource',
          summary: '取某一版的 Markdown 原文',
          parameters: [refParam, versionParam],
          responses: {
            '200': {
              description: 'Markdown 原文',
              headers: { 'X-Page-Version': { description: '返回的版本号', schema: { type: 'integer' } } },
              content: { 'text/markdown': { schema: { type: 'string' } } },
            },
            ...errors(401, 404),
          },
        },
      },
      '/api/v1/pages/{ref}/notes': {
        post: {
          operationId: 'createNote',
          summary: '写一条回复或进展（不发新版本，不改页面状态，网站不会通知用户）',
          description:
            '回复总评（reply_to: "comment"，可带 version）、回复批注（reply_to: 批注 id）或写进展（不写 reply_to）。' +
            '用于不需要用户重新决定的事，例如回答疑问、告诉用户已按他的选择做完；需要用户重新决定或正文要改时发新版本。' +
            '只能回复用户改不了的总评和批注：所在那一版的批阅要先取走（GET …/review 不带 peek），否则 409 review_not_collected。' +
            '同一目标已有文字和链接都一样的一条时不重复写，返回 200 和那一条（replayed: true）。每个页面最多 100 条。',
          parameters: [refParam],
          requestBody: { required: true, content: { 'application/json': { schema: ref('NoteRequest') } } },
          responses: {
            '201': json(ref('NoteResponse'), '已写入'),
            '200': json(ref('NoteResponse'), '同一目标已有同样的文字，没有重复写（replayed: true）'),
            ...errors(400, 401, 404, 409, 413, 415, 429),
          },
        },
        get: {
          operationId: 'listNotes',
          summary: '列出已经写过的回复和进展（整页的，按写的先后）',
          parameters: [refParam],
          responses: { '200': json(ref('NotesResponse'), '回复和进展'), ...errors(401, 404) },
        },
      },
      '/api/v1/pages/{ref}/archive': {
        post: {
          operationId: 'archivePage',
          summary: '归档（用户可以在网站上恢复；方案、汇报发布新版本时自动取消归档，事项、展示页归档后 PUT 返回 409 page_archived）',
          parameters: [refParam],
          responses: { '200': json(ref('ArchiveResponse'), '已归档'), ...errors(401, 404, 429) },
        },
      },
      '/api/v1/board': {
        get: {
          operationId: 'getBoard',
          summary: '这个 key 所在空间的看板：事项和展示页',
          description: `开工前看一眼：事项的卡片字段、项目信息、最近更新、可能过时、挂在下面还没批的页面（带审批信息），以及展示页。不含已归档的。见 ${guide}#board`,
          responses: { '200': json(ref('BoardResponse'), '看板'), ...errors(401) },
        },
      },
      '/api/v1/pages/{ref}/timeline': {
        get: {
          operationId: 'getProjectTimeline',
          summary: '事项的项目时间线（新的在前，只读）',
          description:
            '从已有的记录拼出来：事项的每一版、state 和项目信息（阶段、环境、自动化等级、策略版本）的变化、Agent 写的进展、' +
            `挂在这件事项下的方案和汇报的发布、按题先交、结论、取走和归档。只有事项有时间线（别的类型 400 not_item）。见 ${guide}#project-timeline`,
          parameters: [
            refParam,
            { name: 'limit', in: 'query', required: false, description: '这一页最多几条，1–200，默认 50', schema: { type: 'integer', minimum: 1, maximum: 200 } },
            { name: 'before', in: 'query', required: false, description: '上一页响应里的 next_cursor，取更早的记录', schema: { type: 'string' } },
          ],
          responses: { '200': json(ref('TimelineResponse'), '时间线'), ...errors(400, 401, 404) },
        },
      },
      '/api/v1/dashboards': {
        get: {
          operationId: 'listDashboards',
          summary: '这个 key 所在空间的工作台',
          description: `工作台是一个网页，展示所有项目的最新进展；看过不等于批准。见 ${guide}#dashboard`,
          responses: { '200': json(ref('DashboardsResponse'), '工作台列表'), ...errors(401) },
        },
      },
      '/api/v1/dashboards/{slug}/snapshot': {
        get: {
          operationId: 'getDashboardSnapshot',
          summary: '读回工作台现在的快照（data 是上次发布的原文）',
          parameters: [dashboardParam],
          responses: { '200': json(ref('SnapshotResponse'), '现在的快照'), ...errors(401, 404) },
        },
        put: {
          operationId: 'putDashboardSnapshot',
          summary: '发布工作台快照（或 dry_run 只校验）；第一次发布时自动建好工作台',
          description:
            '每次发完整的一份。内容和线上的相同时不看 expected_revision，只更新 checked_at（changed: false，revision 和 updated_at 不变），原样重试是安全的。' +
            '409 时先重读，只有自己的来源更新时才重算、带新的 revision 再发，不要用旧数据盖掉新的。动态（events）按 id 去重、累积保存。' +
            `可以用 Content-Encoding: gzip，解压后最多 1 MiB。见 ${guide}#dashboard-snapshot`,
          parameters: [dashboardParam, dryRunParam],
          requestBody: { required: true, content: { 'application/json': { schema: ref('SnapshotRequest') } } },
          responses: {
            '200': json(ref('PublishSnapshotResponse'), '已发布、内容没变，或 dry_run 校验通过'),
            ...errors(400, 401, 413, 415, 429),
            '409': json(
              ref('SnapshotConflictResponse'),
              'revision_conflict：你读过之后内容又被改了；checked_at_regressed：线上那一份核对得更晚；too_many_dashboards：这个空间的工作台满 20 个（没有 current）',
            ),
          },
        },
      },
      '/api/v1/dashboards/{slug}/templates': {
        get: {
          operationId: 'listDashboardTemplates',
          summary: '列出自定义视图的各版（新的在前）',
          parameters: [dashboardParam],
          responses: { '200': json(ref('DashboardTemplatesResponse'), '各版和现在用的是哪一版'), ...errors(401, 404) },
        },
        post: {
          operationId: 'createDashboardTemplate',
          summary: '存一版自定义视图，不启用（或 dry_run 只校验）',
          description:
            'HTML、CSS、JS 三段在隔离的窗口里运行：不能联网、读不到用户的登录身份、不能批阅，数据从 dashboard.onData(fn) 来。' +
            `内容和最新一版相同时不重复存（200，replayed: true）。见 ${guide}#dashboard-template`,
          parameters: [dashboardParam, dryRunParam],
          requestBody: { required: true, content: { 'application/json': { schema: ref('DashboardTemplateRequest') } } },
          responses: {
            '201': json(ref('CreateDashboardTemplateResponse'), '已存成新的一版，还没有启用'),
            '200': json(ref('CreateDashboardTemplateResponse'), 'dry_run 校验通过，或内容和最新一版相同（replayed: true）'),
            ...errors(400, 401, 409, 413, 415, 429),
          },
        },
      },
      '/api/v1/dashboards/{slug}/templates/{version}': {
        get: {
          operationId: 'getDashboardTemplate',
          summary: '取自定义视图某一版的源码',
          parameters: [dashboardParam, { name: 'version', in: 'path', required: true, description: '第几版', schema: { type: 'integer', minimum: 1 } }],
          responses: { '200': json(ref('DashboardTemplateDetailResponse'), '这一版的信息和三段源码'), ...errors(401, 404) },
        },
      },
      '/api/v1/dashboards/{slug}/template': {
        put: {
          operationId: 'publishDashboardTemplate',
          summary: '启用某一版、回退到旧版，或回到默认视图（或 dry_run 只校验）',
          description: `只换展示，不改快照的 revision 和数据。见 ${guide}#dashboard-template`,
          parameters: [dashboardParam, dryRunParam],
          requestBody: { required: true, content: { 'application/json': { schema: ref('PublishDashboardTemplateRequest') } } },
          responses: {
            '200': json(ref('PublishDashboardTemplateResponse'), '已换好，或 dry_run 校验通过'),
            ...errors(400, 401, 404, 413, 415, 429),
            '409': json(ref('TemplateConflictResponse'), 'template_conflict：现在用着的不是 expected_version 那一版，current 是现在用着的'),
          },
        },
      },
    },
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer', description: 'API key，形如 abk_<8 位>_<43 位>；在网站的「空间设置 · API key」创建' },
      },
      responses: Object.fromEntries(
        errorCodes.map((c) => [`E${c}`, json(ref('ErrorResponse'), errorText[c]!)]),
      ),
      schemas: {
        ErrorItem: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: str('错误码或警告码，例如 invalid_decision、decision_in_report、page_not_found；警告有 invalid_metrics、invalid_image、invalid_svg、invalid_chart、invalid_flow、invalid_timeline、invalid_box、invalid_echarts、ignored_field、unknown_field'),
            message: str(),
            line: { type: 'integer', description: 'Markdown 里的行号（从 1 开始）' },
            field: str('出错的字段'),
            hint: str('怎么改对'),
            docs: str('说明文档的小节链接'),
          },
        },
        ErrorResponse: {
          type: 'object',
          required: ['error', 'errors'],
          properties: { error: ref('ErrorItem'), errors: { type: 'array', items: ref('ErrorItem') } },
        },
        Warning: ref('ErrorItem'),
        PublishEnvelope: {
          type: 'object',
          required: ['markdown'],
          properties: {
            markdown: str('Markdown 原文'),
            path: nullable(str('覆盖 front matter 的 path')),
            slug: nullable(str('覆盖 front matter 的 slug')),
          },
        },
        PageStatus: { type: 'string', enum: ['pending', 'reviewed', 'collected', 'archived', 'live'], description: 'live：事项和展示页（未归档）' },
        ItemState: {
          type: 'string',
          enum: ['needs_you', 'working', 'waiting', 'on_hold', 'done'],
          description: '事项在等谁：等用户、Agent 在做、等外部、先放着、已完结',
        },
        StageInfo: { type: 'object', properties: { steps: strArray, current: nullable(str()) } },
        ProjectInfo: {
          type: 'object',
          description: '事项的项目信息（front matter 的 project）：Agent 本地策略的展示副本，网站不执行',
          properties: {
            phase: nullable(str('当前阶段')),
            env: { ...strArray, description: '当前环境' },
            automation: nullable({ type: 'string', enum: ['manual', 'assist', 'full'], description: '自动化等级：手动 / 半自动 / 全自动' }),
            allowed: { ...strArray, description: '当前阶段 Agent 可以自己做的动作' },
            manual: { ...strArray, description: '当前阶段始终由用户本人做的动作（硬边界动作不管写没写都由用户做）' },
            scope: nullable(str('授权范围的一句话说明')),
            policy_rev: nullable(str('本地策略的版本号')),
          },
        },
        ApprovalInfo: {
          type: 'object',
          description: '方案的审批信息（front matter 的 approval）。网站只收集结论，不执行任何动作',
          properties: {
            action: {
              type: 'string',
              enum: ['merge', 'release', 'prod_deploy', 'prod_write', 'permission', 'new_agent', 'scope_expand', 'external_commitment', 'phase_change', 'test_deploy', 'external_message', 'other'],
            },
            target: nullable(str('对什么做')),
            executor: { type: 'string', enum: ['agent', 'owner'], description: '同意后谁去做；硬边界动作一律是 owner（用户本人手动做，同意只表示确认）' },
            risk: nullable({ type: 'string', enum: ['low', 'medium', 'high'] }),
            hard_boundary: { type: 'boolean', description: 'action 是不是硬边界：merge、release、prod_deploy、prod_write、permission、new_agent、scope_expand、external_commitment' },
          },
        },
        TimelineEvent: {
          type: 'object',
          required: ['id', 'kind', 'at', 'title', 'detail', 'version'],
          properties: {
            id: str('稳定的 id'),
            kind: {
              type: 'string',
              enum: ['item_version', 'state_change', 'project_change', 'progress', 'page_published', 'review_batch', 'review_submitted', 'review_collected', 'page_archived'],
            },
            at: str('发生时间（ISO 8601 UTC）'),
            title: str('一句话说明'),
            detail: nullable(str('补充：这一版的 changes、进展的正文、用户的总评')),
            version: nullable({ type: 'integer' }),
            state: { type: 'object', description: 'state_change：前后的 state', properties: { from: nullable(ref('ItemState')), to: nullable(ref('ItemState')) } },
            changed: {
              type: 'array',
              description: 'project_change：变了的字段',
              items: {
                type: 'object',
                properties: { field: { type: 'string', enum: ['phase', 'env', 'automation', 'policy_rev'] }, from: nullable(str()), to: nullable(str()) },
              },
            },
            page: {
              type: 'object',
              description: '挂着的方案、汇报',
              properties: { id: str(), slug: nullable(str()), title: str(), type: { type: 'string', enum: ['plan', 'report'] }, url: str() },
            },
            verdict: { type: 'string', enum: ['approve', 'revise', 'reject', 'not_mine', 'on_hold', 'acknowledged'] },
            approval: nullable(ref('ApprovalInfo')),
            links: { type: 'array', items: { type: 'object', properties: { url: str(), label: nullable(str()) } } },
          },
        },
        TimelineResponse: {
          type: 'object',
          properties: {
            events: { type: 'array', items: ref('TimelineEvent'), description: '新的在前' },
            next_cursor: nullable(str('还有更早的记录时，传给 before 取下一页')),
            next,
          },
        },
        PageSummary: {
          type: 'object',
          properties: {
            id: str(),
            slug: nullable(str()),
            title: str(),
            path: str(),
            status: ref('PageStatus'),
            version: { type: 'integer' },
            url: str('给用户打开的页面链接'),
            type: {
              type: 'string',
              enum: ['report', 'item', 'display'],
              description: '当前版本是汇报、事项、展示页时出现；方案没有这个字段',
            },
            state: { ...ref('ItemState'), description: '只在事项上出现' },
            stage: nullable(ref('StageInfo')),
            next: nullable(str('只在事项上出现：下一步是什么、等谁做')),
            due: nullable(str('只在事项上出现：截止日期 YYYY-MM-DD')),
            project: { ...nullable(ref('ProjectInfo')), description: '只在事项上出现：项目信息，没写为 null' },
            approval: { ...ref('ApprovalInfo'), description: '只在写了 approval 的方案上出现' },
          },
        },
        DecisionSummary: {
          type: 'object',
          properties: {
            id: str(),
            type: { type: 'string', enum: ['single', 'multi', 'text'] },
            options: { ...strArray, description: '选项 id；简写的选项自动编号 o1、o2……' },
            recommended: strArray,
            minor: { type: 'boolean', enum: [true], description: '只在细项（题目写了 minor: true）上出现，普通题没有这个字段' },
          },
        },
        MeResponse: {
          type: 'object',
          properties: {
            space: { type: 'object', properties: { id: str(), name: str() } },
            key: {
              type: 'object',
              properties: { name: str(), prefix: str(), scopes: strArray, expires_at: { type: 'null' } },
            },
            guide: str(),
            next,
          },
        },
        CreatePageResponse: {
          type: 'object',
          properties: {
            page: ref('PageSummary'),
            created_folders: strArray,
            decisions: { type: 'array', items: ref('DecisionSummary') },
            warnings: { type: 'array', items: ref('ErrorItem') },
            replayed: { type: 'boolean', description: '同 slug 同内容的重放' },
            dry_run: { type: 'boolean' },
            valid: { type: 'boolean' },
            next,
          },
        },
        PublishVersionResponse: {
          type: 'object',
          properties: {
            page: ref('PageSummary'),
            changed: { type: 'boolean' },
            annotations_carried: { type: 'object', properties: { open: { type: 'integer' } } },
            replies_applied: { type: 'integer', description: 'front matter 的 replies 写入了几条（回复批注和回复总评合计）' },
            uncollected_review: nullable({
              type: 'object',
              properties: { version: { type: 'integer' }, verdict: { type: 'string', enum: verdictEnum, description: verdictText }, submitted_at: str(), batch: batchProp },
            }),
            warnings: { type: 'array', items: ref('ErrorItem') },
            dry_run: { type: 'boolean' },
            valid: { type: 'boolean' },
            next,
          },
        },
        PageStatusResponse: {
          type: 'object',
          properties: {
            page: { allOf: [ref('PageSummary'), { type: 'object', properties: { updated_at: str() } }] },
            review: nullable({
              type: 'object',
              properties: {
                version: { type: 'integer' },
                state: { type: 'string', enum: ['draft', 'submitted'] },
                verdict: nullable({ type: 'string', enum: verdictEnum, description: verdictText }),
                submitted_at: nullable(str()),
                collected_at: nullable(str()),
                batch: batchProp,
                decided: { ...strArray, description: '只在这一版用户按题提交过时出现：已经交给你的题 id' },
                undecided: { ...strArray, description: '只在这一版用户按题提交过时出现：还没定的题 id（整页结论提交后为空数组）' },
              },
            }),
            notes: {
              type: 'array',
              items: ref('AgentNote'),
              description: '你写过的回复和进展（整页的，按写的先后）；页面没有回复和进展时没有这个字段',
            },
            next,
          },
        },
        ReviewDecision: {
          type: 'object',
          properties: {
            id: str(),
            question: str(),
            type: { type: 'string', enum: ['single', 'multi', 'text'] },
            answer: nullable({ ...strArray, description: '选中的选项 id。没选（包括只写了备注）时为 null；填空题一律为 null，回答在 text' }),
            answer_labels: nullable(strArray),
            other: nullable(str()),
            text: nullable(str('填空题的回答。没填（包括只写了备注）或不是填空题时为 null')),
            note: nullable(
              str('用户给这道题写的备注，没写时为 null。没选也没填的题（answer 和 text 为 null）：note 为 null 是没作答，有内容是只写了备注'),
            ),
            recommended: strArray,
            followed_recommendation: nullable({ type: 'boolean' }),
            skipped: {
              type: 'boolean',
              description:
                '没选也没填为 true，选了或填了为 false。整页结论管的题只写了备注也是 true（用 note 和没作答区分）；按题提交先交出来的题一律为 false。只写了备注的题不是没作答：先交的题和结论为 approve、revise 时按备注办，不要按推荐（说明文档 #review、#partial）',
            },
            batch: { type: 'integer', description: '只在这一版用户按题提交过时出现：这题是这一版的第几批交的（整页结论管的题是最后一批，等于 review.batch；小于它的是这次一起取到的先交的题）' },
            minor: { type: 'boolean', enum: [true], description: '只在细项（题目写了 minor: true）上出现，普通题没有这个字段（说明文档 #decision）' },
            by_recommendation: {
              type: 'boolean',
              description:
                '只在细项上出现。true：用户没展开（没作答、也没写备注），结论是 approve、revise 时照推荐执行，不用再问（skipped 仍为 true，answer 为 null）；' +
                'false：用户作答过、只写了备注，或者是没有推荐的填空题细项',
            },
            minor_notice: {
              type: 'object',
              description:
                '只在没作答、但页面上提示过用户看一眼的细项上出现（说明文档 #decision）：recommendation_changed 推荐和他在第 version 版见到的不同（before 是当时的推荐项），' +
                'previous_answer 他在第 version 版答过、这一版没沿用上（before 是当时选的、填的，不会为空）。recommendation_changed 时 before 为空数组表示那一版这道题没有推荐。' +
                'by_recommendation 照常，结论是 approve、revise 时照推荐执行',
              properties: {
                reason: { type: 'string', enum: ['recommendation_changed', 'previous_answer'] },
                version: { type: 'integer' },
                before: strArray,
              },
            },
          },
        },
        ReviewAnnotation: {
          type: 'object',
          properties: {
            id: str(),
            kind: { type: 'string', enum: ['comment', 'change_request', 'question'] },
            section: nullable(str()),
            block: str(),
            quote: nullable(str()),
            body: str(),
            from_version: {
              type: 'integer',
              description:
                '批注写在第几版。小于这一版说明是用户在更早的版本上写了、当时没随批阅提交，这次一起交给你；block/section 已按这一版定位，原文在这一版里找不到时挂在同名章节或整页（整页时 block 为空字符串、section 为 null）',
            },
          },
        },
        ReviewResultResponse: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['collected', 'reviewed'] },
            version: { type: 'integer' },
            review: {
              type: 'object',
              properties: {
                id: str(),
                verdict: { type: 'string', enum: verdictEnum, description: verdictText },
                submitted_at: str(),
                collected_at: nullable(str()),
                comment: str(),
                decisions: {
                  type: 'array',
                  items: ref('ReviewDecision'),
                  description: '每道选择题一项；汇报为空数组。用户按题提交过时只有这次交的题（之前交过的在 decided_earlier，还没定的在 undecided）',
                },
                annotations: { type: 'array', items: ref('ReviewAnnotation') },
                batch: batchProp,
                undecided: {
                  type: 'array',
                  description:
                    '只在用户按题提交过时出现：还没决定的题，不要按推荐办，也不是用户跳过了；整页结论之后为空数组。' +
                    '细项多一个 minor: true，等整页结论：那时用户没展开的照推荐办（by_recommendation 为 true）',
                  items: {
                    type: 'object',
                    properties: { id: str(), question: str(), required: { type: 'boolean' }, minor: { type: 'boolean', enum: [true], description: '只在细项上出现' } },
                  },
                },
                decided_earlier: {
                  type: 'array',
                  description: '只在用户按题提交过时出现：之前已经交给你、这次不重复给的题（交在第几版、那一版第几批），照那时的决定办',
                  items: {
                    type: 'object',
                    properties: {
                      id: str(),
                      question: str(),
                      version: { type: 'integer' },
                      batch: { type: 'integer' },
                      collected: { type: 'boolean', description: '你取走了没有；false 是之前版本先交、你还没取走的，用 ?version=N 取' },
                    },
                  },
                },
              },
            },
            markdown: str('给模型读的摘要；汇报的标题是「# 汇报已阅（第 N 版）」，没有「## 决定」一节；有回复和进展时末尾多一节「## 你已经写过的回复和进展」'),
            notes: {
              type: 'array',
              items: ref('AgentNote'),
              description: '你写过的回复和进展（整页的，按写的先后）；页面没有回复和进展时没有这个字段',
            },
            next,
          },
        },
        ReviewPendingResponse: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: ['pending'] },
            version: { type: 'integer' },
            review: { type: 'null' },
            waited_seconds: { type: 'integer' },
            current_version: { type: 'integer', description: '请求的版本已经不是最新时给出' },
            next,
          },
        },
        ReviewArchivedResponse: {
          type: 'object',
          description: '没有可取的结果且页面已归档：不会再有批阅结果，不要再等或轮询',
          properties: {
            status: { type: 'string', enum: ['archived'] },
            version: { type: 'integer' },
            review: { type: 'null' },
            waited_seconds: { type: 'integer' },
            archived_at: str('归档时间（ISO 8601）'),
            current_version: { type: 'integer', description: '请求的版本已经不是最新时给出' },
            next,
          },
        },
        ReviewLiveResponse: {
          type: 'object',
          description: '事项和展示页没有批阅结果：立即返回，不等待，不改任何状态',
          properties: {
            status: { type: 'string', enum: ['live'] },
            version: { type: 'integer' },
            review: { type: 'null' },
            waited_seconds: { type: 'integer' },
            next,
          },
        },
        BoardCard: {
          type: 'object',
          description: '看板上的一张卡。事项另带 state、stage、next、due、state_since、project、pending_pages；展示页没有',
          properties: {
            id: str(),
            slug: nullable(str()),
            title: str(),
            type: { type: 'string', enum: ['item', 'display'] },
            summary: str(),
            path: str(),
            version: { type: 'integer' },
            refresh: nullable(str('预期多久更新一次，例如 4h')),
            updated_at: str('最近更新：当前版本的发布时间和最近一条进展里较晚的那个'),
            stale: { type: 'boolean', description: '可能过时：写了 refresh 时超过 1.5 倍没更新；事项没写 refresh、还在等用户 / 在做 / 等外部时超过 72 小时' },
            url: str(),
            state: ref('ItemState'),
            stage: nullable(ref('StageInfo')),
            next: nullable(str()),
            due: nullable(str()),
            state_since: str('当前这个 state 从什么时候开始'),
            project: nullable(ref('ProjectInfo')),
            pending_pages: {
              type: 'array',
              description: '挂在这件事项下、还在用户待处理队列里的方案和汇报',
              items: {
                type: 'object',
                properties: {
                  id: str(),
                  slug: nullable(str()),
                  title: str(),
                  type: { type: 'string', enum: ['report'] },
                  approval: nullable(ref('ApprovalInfo')),
                  url: str(),
                },
              },
            },
          },
        },
        BoardResponse: {
          type: 'object',
          properties: {
            space: { type: 'object', properties: { id: str(), name: str() } },
            items: { type: 'array', items: ref('BoardCard'), description: '事项（含已完结），最近更新的在前' },
            displays: { type: 'array', items: ref('BoardCard'), description: '展示页，最近更新的在前' },
            pending: {
              type: 'object',
              properties: {
                count: { type: 'integer' },
                reports: { type: 'integer' },
                approvals: { type: 'integer', description: '其中带审批信息（approval）的方案几份' },
                owner_actions: { type: 'integer', description: '其中同意后要用户本人手动做的几份（executor: owner）' },
              },
              description: '这个空间待处理的方案和汇报一共几份、其中汇报几份',
            },
            next,
          },
        },
        ListPagesResponse: {
          type: 'object',
          properties: {
            items: {
              type: 'array',
              items: { allOf: [ref('PageSummary'), { type: 'object', properties: { updated_at: str(), batch: batchProp } }] },
            },
            next_cursor: nullable(str()),
            next,
          },
        },
        FolderNode: {
          type: 'object',
          properties: {
            path: str(),
            pages: { type: 'integer', description: '直接放在这个目录下、未归档的页面数' },
            children: { type: 'array', items: ref('FolderNode') },
          },
        },
        FoldersResponse: {
          type: 'object',
          properties: { path: str(), pages: { type: 'integer' }, folders: { type: 'array', items: ref('FolderNode') }, next },
        },
        NoteLink: {
          type: 'object',
          required: ['url', 'label'],
          properties: { url: str('http(s) 地址'), label: nullable(str('没写时为 null，网页上显示域名')) },
        },
        NoteRequest: {
          type: 'object',
          required: ['text'],
          properties: {
            text: { type: 'string', minLength: 1, description: '去掉首尾空白后 1–1000 字（按码点），可以多行；按纯文本显示' },
            reply_to: nullable({
              oneOf: [
                { type: 'string', description: '"comment" 回复总评；批注 id（an_ 开头）回复这条批注' },
                { type: 'object', required: ['comment'], properties: { comment: { type: 'integer', description: '回复第几版的总评' } } },
                { type: 'object', required: ['annotation'], properties: { annotation: str('批注 id') } },
              ],
              description: '不写为进展。也接受响应里 note.reply_to 的写法 {"comment": 2}、{"annotation": "an_..."}',
            }),
            version: nullable({
              type: 'integer',
              minimum: 1,
              description: '只和 reply_to: "comment" 一起用：回复第几版的总评；不写时回复最近一个已提交、总评不为空的版本',
            }),
            links: {
              type: 'array',
              maxItems: 5,
              description: '每项是地址字符串，或 { label, url }；只接受 http(s) 完整地址，不带用户名密码，label 最多 60 字',
              items: {
                oneOf: [
                  { type: 'string' },
                  { type: 'object', required: ['url'], properties: { url: str(), label: nullable(str()) } },
                ],
              },
            },
          },
        },
        AgentNote: {
          type: 'object',
          properties: {
            id: str('nt_ 开头'),
            kind: { type: 'string', enum: ['progress', 'comment_reply', 'annotation_reply'] },
            version: { type: 'integer', description: '写的时候页面是第几版' },
            text: str(),
            links: { type: 'array', items: ref('NoteLink') },
            reply_to: nullable({
              oneOf: [
                { type: 'object', required: ['comment'], properties: { comment: { type: 'integer', description: '回复第几版的总评' } } },
                { type: 'object', required: ['annotation'], properties: { annotation: str('批注 id') } },
              ],
            }),
            created_at: str(),
            seen: { type: 'boolean', description: '用户在网页上看过' },
          },
        },
        NoteResponse: {
          type: 'object',
          properties: {
            note: ref('AgentNote'),
            page: { allOf: [ref('PageSummary'), { type: 'object', properties: { updated_at: str() } }] },
            replayed: { type: 'boolean', description: '同一目标已有同样的文字，没有重复写' },
            next,
          },
        },
        NotesResponse: {
          type: 'object',
          properties: { notes: { type: 'array', items: ref('AgentNote') }, next },
        },
        ArchiveResponse: {
          type: 'object',
          properties: { page: { type: 'object', properties: { id: str(), status: { type: 'string', enum: ['archived'] } } }, next },
        },
        DashboardsResponse: {
          type: 'object',
          properties: {
            dashboards: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  slug: str(),
                  url: str('给用户打开的链接，以后不变'),
                  revision: { type: 'integer', description: '内容变过几次；0 表示还没发过快照' },
                  checked_at: nullable(str('最近一次核对的时间')),
                  updated_at: nullable(str('内容最近一次变化的时间')),
                  template_version: nullable({ type: 'integer', description: '现在用的自定义视图是第几版；null 是默认视图' }),
                },
              },
            },
            next,
          },
        },
        DashboardLink: {
          type: 'object',
          description: 'url 和 page 至少写一个，都写时先用 page',
          properties: {
            label: snapText('显示的文字', TITLE_MAX),
            url: snapText('http、https 的完整地址，不能带用户名密码', 2000),
            page: snapText('本空间页面的 slug 或 id；找不到时只显示文字', 200),
          },
        },
        DashboardProject: {
          type: 'object',
          required: ['id', 'name'],
          properties: {
            id: snapId,
            name: snapTitle,
            stage: snapText('现在的阶段，一个短词', 200),
            summary: snapText('现在怎样'),
            next: snapText('下一步'),
            owner: snapText('谁在负责', 200),
            due_at: snapTime('截止时间'),
            updated_at: snapTime('最近更新的时间'),
            page: snapText('关联的事项；不写时按 id 找同名 slug 的事项', 200),
            ...snapLinks,
          },
        },
        DashboardTask: {
          type: 'object',
          required: ['id', 'title', 'state'],
          properties: {
            id: snapId,
            title: snapTitle,
            state: { type: 'string', enum: [...TASK_STATES] },
            project_id: snapText('属于哪个项目；不写或 null 是独立事项', ID_MAX),
            summary: snapText('现在怎样'),
            next: snapText('下一步'),
            owner: snapText('谁在做', 200),
            updated_at: snapTime('最近更新的时间'),
            ...snapDeadlines,
            next_check_at: snapTime('下次什么时候再去看；不是截止'),
            blocked_by: nullable({ ...strArray, maxItems: 50, description: '被哪些任务挡住：任务 id 的列表' }),
            waiting_for: {
              description: '在等什么：一句话，或 { who, what, since }',
              anyOf: [
                { type: 'string', maxLength: TEXT_MAX },
                { type: 'object', properties: { who: snapText('等谁', TITLE_MAX), what: snapText('等什么'), since: snapTime('从什么时候开始等') } },
                { type: 'null' },
              ],
            },
            waiting_kind: snapWord(WAITING_KINDS, '在等谁：owner 用户本人、external 别人、date 到日子、internal 内部在做；只在 state 是 waiting 时有用'),
            can_prepare: snapText('等的时候自己能先准备什么'),
            parent_id: snapText('归在哪一件任务下面：一件事有几份独立的交付物时，每份写一条任务，指着同一个父项', ID_MAX),
            deliverable_id: snapText('这一份交付物的稳定编号，续办、重开后不变', ID_MAX),
            stage: snapText('走到哪一步，一个短词，例如「调研已交回」「待验证」', 200),
            last_result: snapText('这一份上次交出的成果'),
            also: snapAlso,
            ...snapLinks,
          },
        },
        DashboardEvent: {
          type: 'object',
          required: ['id', 'at', 'title'],
          properties: {
            id: { ...snapId, description: '稳定的去重键：同一个 id 只算一条，内容改了就换成新的' },
            at: { type: 'string', format: 'date-time', description: '发生的时间，要带时区' },
            title: snapTitle,
            kind: snapText('progress 进展（不写时按它）、result 结果、decision 决定、blocker 受阻、correction 更正；别的值照收', 40),
            project_id: snapText('属于哪个项目', ID_MAX),
            task_id: snapText('相关的任务', ID_MAX),
            detail: snapText('补充说明'),
            ...snapLinks,
          },
        },
        DashboardEntry: {
          type: 'object',
          description: '待决定、承诺、日程、自动代办、效果验证共用一套字段，各写用得上的',
          required: ['id', 'title'],
          properties: snapEntry,
        },
        DashboardHealth: {
          type: 'object',
          required: ['state'],
          properties: {
            state: { type: 'string', enum: [...HEALTH_STATES] },
            issues: { ...strArray, maxItems: 100, description: '现在有什么问题，简短文字' },
            metrics: {
              type: 'array',
              description: '可选的几个数字',
              items: { type: 'object', properties: { label: str(), value: { type: ['string', 'number', 'boolean'] } } },
            },
            sources: {
              type: 'array',
              description: '各个数据来源的状态。一个来源取不到（error、unknown）、而它负责的那一节是空的时，页面沿用上次取到的内容并标明时间',
              items: {
                type: 'object',
                properties: {
                  id: str(),
                  label: str('页面上显示的名字'),
                  state: { type: 'string', enum: [...HEALTH_STATES, 'partial', 'off'], description: 'partial 按 warn 显示，off 不显示' },
                  at: snapTime('这个来源上次成功的时间，只给取不到的来源写'),
                  checked_at: snapTime('同 at，两种写法都收'),
                  error: snapText('取不到的原因'),
                  detail: snapText('同 error，两种写法都收'),
                  sections: { type: 'array', items: { type: 'string', enum: [...DASHBOARD_SECTIONS] }, description: '它负责哪几节；不写时 id 正好是某一节的名字就算负责那一节' },
                },
              },
            },
          },
        },
        DashboardData: {
          type: 'object',
          description:
            '快照的内容：七个列表和 health 都要写，没有内容写 []；verifications 可以整节不写。协议里没有的字段照收、读回时照样返回，但页面上看不到。不要放密钥和私人内容。' +
            `第一版之后加的字段（任务和待决定里的一部分，以及 verifications 这一节）写错了不退回：写得不对的当没写，超过上限的截掉，warnings 里给 ignored_value；哪些是后加的见 ${guide}#dashboard-snapshot`,
          required: ['schema_version', ...DASHBOARD_SECTIONS.filter((s) => !OPTIONAL_SECTIONS.includes(s)), 'health'],
          properties: {
            schema_version: { type: 'integer', enum: [DASHBOARD_SCHEMA_VERSION] },
            projects: { type: 'array', maxItems: SECTION_MAX.projects, items: ref('DashboardProject') },
            tasks: { type: 'array', maxItems: SECTION_MAX.tasks, items: ref('DashboardTask') },
            events: { type: 'array', maxItems: SECTION_MAX.events, items: ref('DashboardEvent'), description: '动态：按 id 去重、累积保存，每次带最近的一批就行' },
            decisions: { type: 'array', maxItems: SECTION_MAX.decisions, items: ref('DashboardEntry'), description: '待决定：只列出来、跳到 page 去处理' },
            commitments: { type: 'array', maxItems: SECTION_MAX.commitments, items: ref('DashboardEntry'), description: '承诺' },
            agenda: { type: 'array', maxItems: SECTION_MAX.agenda, items: ref('DashboardEntry'), description: '日程' },
            actions: { type: 'array', maxItems: SECTION_MAX.actions, items: ref('DashboardEntry'), description: '自动代办：Agent 替用户办了的事' },
            verifications: { type: 'array', maxItems: SECTION_MAX.verifications, items: ref('DashboardEntry'), description: '效果验证：交付以后有没有效果。可以整节不写' },
            health: ref('DashboardHealth'),
          },
        },
        SnapshotRequest: {
          type: 'object',
          required: ['expected_revision', 'checked_at', 'data'],
          properties: {
            expected_revision: { type: 'integer', minimum: 0, description: '开始算这份数据之前读到的 revision；还没有快照时写 0' },
            checked_at: { type: 'string', format: 'date-time', description: '这次核对来源的时间，要带时区；不能比线上的早，不能比服务器的时间晚 5 分钟以上' },
            data: ref('DashboardData'),
          },
        },
        SnapshotResponse: {
          type: 'object',
          properties: {
            revision: { type: 'integer', description: '内容变过几次，从 1 开始' },
            content_hash: str('data 按键名排序、不留空格的 JSON 的 SHA-256（hex）；算法见说明文档 #dashboard-snapshot'),
            checked_at: str('最近一次核对的时间'),
            updated_at: str('内容最近一次变化的时间'),
            data: { ...ref('DashboardData'), description: '上次发布的原文，含协议里没有的字段' },
            url: str('给用户打开的链接，以后不变'),
            next,
          },
        },
        PublishSnapshotResponse: {
          allOf: [
            ref('SnapshotResponse'),
            {
              type: 'object',
              properties: {
                changed: { type: 'boolean', description: '这次内容有没有变；false 时只更新了 checked_at' },
                warnings: { type: 'array', items: ref('ErrorItem'), description: 'unknown_project、unknown_task：提到的项目、任务不在这份快照里；ignored_value：后加的可选字段写得不对或太长，当没写或截掉了' },
                dry_run: { type: 'boolean' },
              },
            },
          ],
        },
        SnapshotConflictResponse: {
          allOf: [
            ref('ErrorResponse'),
            {
              type: 'object',
              properties: {
                current: {
                  type: 'object',
                  description: '线上现在的版本；还没有快照时 revision 是 0，其余为 null',
                  properties: { revision: { type: 'integer' }, content_hash: nullable(str()), checked_at: nullable(str()), updated_at: nullable(str()) },
                },
              },
            },
          ],
        },
        DashboardTemplate: {
          type: 'object',
          properties: {
            version: { type: 'integer' },
            note: str(),
            bytes: { type: 'integer', description: '三段合计多少字节' },
            created_at: str(),
            created_by: {
              type: 'object',
              description: '谁存的：key 是 Agent，user 是用户自己在网页上存的',
              properties: { kind: { type: 'string', enum: ['key', 'user'] }, name: str() },
            },
            published: { type: 'boolean', description: '现在用的是不是这一版' },
          },
        },
        DashboardTemplateRequest: {
          type: 'object',
          description: '三段不能全空，合计最多 512 KiB',
          required: ['html', 'css', 'js'],
          properties: {
            html: str('放进页面正文的内容，不用写 <html>、<body>'),
            css: str('样式，不用写 <style>'),
            js: str('脚本，不用写 <script>；数据用 dashboard.onData(fn) 取'),
            note: { type: 'string', maxLength: 200, description: '这一版改了什么' },
          },
        },
        CreateDashboardTemplateResponse: {
          type: 'object',
          properties: {
            template: nullable({ ...ref('DashboardTemplate'), description: 'dry_run 时为 null' }),
            warnings: { type: 'array', items: ref('ErrorItem'), description: '沙箱里不起作用的写法，照样能存：external_resource 外部的脚本、样式、图片，external_css 外部样式，blocked_api 联网和存储的接口' },
            replayed: { type: 'boolean', description: '内容和最新一版相同，没有重复存' },
            dry_run: { type: 'boolean' },
            next,
          },
        },
        DashboardTemplatesResponse: {
          type: 'object',
          properties: {
            published: nullable({ type: 'integer', description: '现在用的是第几版；null 是默认视图' }),
            templates: { type: 'array', items: ref('DashboardTemplate'), description: '新的在前' },
            next,
          },
        },
        DashboardTemplateDetailResponse: {
          allOf: [ref('DashboardTemplate'), { type: 'object', properties: { html: str(), css: str(), js: str(), next } }],
        },
        PublishDashboardTemplateRequest: {
          type: 'object',
          required: ['version', 'expected_version'],
          properties: {
            version: nullable({ type: 'integer', minimum: 1, description: '换成第几版；null 是回到默认视图' }),
            expected_version: nullable({ type: 'integer', minimum: 1, description: '你以为现在用着的那一版；用着默认视图时写 null' }),
          },
        },
        PublishDashboardTemplateResponse: {
          type: 'object',
          properties: { published: nullable({ type: 'integer', description: '现在用的是第几版；null 是默认视图' }), dry_run: { type: 'boolean' }, next },
        },
        TemplateConflictResponse: {
          allOf: [
            ref('ErrorResponse'),
            {
              type: 'object',
              properties: {
                current: { type: 'object', properties: { version: nullable({ type: 'integer', description: '现在用着的是第几版；null 是默认视图' }) } },
              },
            },
          ],
        },
      },
    },
  };
}
