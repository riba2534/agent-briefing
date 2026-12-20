/**
 * /openapi.json：OpenAPI 3.1 描述 Agent API 的各个接口、Bearer 鉴权和统一的错误格式；页面分方案和汇报两类，
 * Agent 不发新版本时可以写回复和进展（notes）。
 */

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
      '篇幅提醒（long_page、long_lead、many_decisions、long_decision、no_visual，见说明文档 #writing）同样只是警告',
    401: '缺少 key（missing_key）、key 无效（invalid_key）或已吊销（key_revoked）',
    404:
      '页面或版本不存在（page_not_found / version_not_found）；不属于这个 key 所在空间的页面也是 404。' +
      '写回复时要回复的总评或批注不存在：reply_target_not_found',
    409: 'slug_taken、idempotency_conflict；事项、展示页已被用户归档时 PUT 返回 page_archived；回复和进展已满 100 条（too_many_notes），或要回复的总评、批注所在那一版的批阅还没取走（review_not_collected）',
    413: 'too_large：内容超过 1 MiB（按解压后计算，内联图片也算在内；有内联图片时错误信息里写图片张数、合计大小，line 指向最大的一张）',
    415: 'unsupported_media_type：不支持的 Content-Type 或 Content-Encoding（写回复和进展只接受 application/json）',
    429: 'rate_limited（写操作每个 key 每分钟 60 次，含写回复和进展）或 too_many_waits（每个 key 同时最多 5 个等待）；带 Retry-After',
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
        `Agent 用同一个 slug 原地更新，不批阅。每个成功响应都带 next 字段。完整说明：${guide}`,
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
      },
    },
  };
}
