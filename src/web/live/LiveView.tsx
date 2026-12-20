/**
 * 活页（事项、展示页）的阅读视图（/p/:pageId，页面当前是活页时由 ReviewPage 换成它）。
 * 没有提交栏、作答和结论，也不能写批注：页头是卡片字段（事项）或标题、摘要、更新时间（展示页），
 * 下面依次是正文（和批阅页同一套渲染 BriefingDocument）、Agent 的进展（新的在上）、挂在这件事下的方案和汇报、相关链接。
 * 能看历史版本；机主能移动、归档、恢复（页面列表同一个菜单）。
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import type { ParsedBriefing } from '../../shared/briefing/types';
import type { FolderTreeResponse, PageDetailResponse, PageResponse, RelatedPageDTO } from '../../shared/web-api';
import { api, errorMessage } from '../api';
import { MoveDialog } from '../components/dialogs';
import { PageCrumbs } from '../components/Crumbs';
import { PageActionsMenu } from '../components/PageActions';
import { pageHref } from '../pages/lib/space-view';
import { AgentNotesCard, useNotesSeen } from '../review/AgentNotes';
import { BriefingDocument } from '../review/markdown';
import { webLinkItems } from '../review/note-text';
import { RelatedLinkList } from '../review/Overview';
import { durationText } from '../../shared/live';
import { formatDateTime } from '../ui/format';
import { useForegroundRefresh } from '../ui/foreground';
import { MarkLabel, StatusChip, StatusMark, TypeTag, VerdictChip } from '../ui/StatusChip';
import { useToast } from '../ui/toast';
import { DueLine, StageMini, StateLabel, UpdatedLine } from './parts';
import { ApprovalChips, ProjectPanel, ProjectTimeline } from './project';
import { LatestOnly, liveDetailPath, loadLatest } from './refetch';
import '../styles/board.css';

export interface LiveViewProps {
  data: PageDetailResponse & { live: NonNullable<PageDetailResponse['live']> };
  parsed: ParsedBriefing;
  /** 切换到某个版本；null 表示最新版。 */
  onGoVersion: (version: number | null) => void;
  /** 回到前台、归档恢复移动之后取到了新详情：原地换上。 */
  onFreshDetail: (detail: PageDetailResponse) => void;
  /** 地址栏上要看的版本（?v=，没有为 null）：刷新按它取，和 ReviewPage 核对的是同一个。 */
  requested: string | null;
}

/** 正文里的选择题：活页不能有（发布时就拒收），万一有也不显示题目卡片。 */
const noDecision = () => null;

/** 挂在这件事下的一份方案或汇报：状态（或结论）、标题、摘要；方案带审批信息时标动作、风险和谁去做。 */
function RelatedRow({ page }: { page: RelatedPageDTO }) {
  return (
    <li>
      <Link className="lv-rel glass-row" to={pageHref(page.id)}>
        <span className="lv-rel-status">
          {page.verdict ? <VerdictChip verdict={page.verdict} type={page.type} /> : <StatusChip status={page.status} type={page.type} />}
        </span>
        <span className="lv-rel-main">
          <span className="lv-rel-title">
            <TypeTag type={page.type} />
            {page.title || '（无标题）'}
          </span>
          {page.approval ? (
            <span className="lv-rel-approval">
              <ApprovalChips approval={page.approval} />
              {page.approval.target ? <span className="lv-rel-target">{page.approval.target}</span> : null}
            </span>
          ) : null}
          {page.summary ? <span className="lv-rel-sum">{page.summary}</span> : null}
        </span>
      </Link>
    </li>
  );
}

export function LiveView({ data, parsed, onGoVersion, onFreshDetail, requested }: LiveViewProps) {
  const toast = useToast();
  const { card, related } = data.live;
  const pageId = data.page.id;
  const version = data.version.version;
  const isCurrent = data.version.isCurrent;
  const fm = parsed.frontMatter;
  const title = fm?.title || data.page.title;
  const space = data.page.space;
  const origin = typeof window === 'undefined' ? null : window.location.origin;
  const archived = data.page.status === 'archived';
  const [busy, setBusy] = useState(false);
  const [moveTree, setMoveTree] = useState<FolderTreeResponse | null>(null);

  // 卸载后（切到别的版本、别的页面）回来的响应丢掉；几次刷新同时在途时丢掉先发后到的（见 refetch.ts）
  const [guard] = useState(() => new LatestOnly());
  useEffect(() => {
    guard.attach();
    return () => guard.detach();
  }, [guard]);
  const refetch = useCallback(
    () => loadLatest(guard, () => api<PageDetailResponse>('GET', liveDetailPath(pageId, requested)), onFreshDetail),
    [guard, pageId, requested, onFreshDetail],
  );
  // 回到前台、恢复联网时原地换上新详情（Agent 可能刚更新过）
  useForegroundRefresh(() => void refetch().catch(() => undefined));

  const notes = data.notes ?? [];
  const fresh = useNotesSeen(pageId, notes);
  const newestFirst = [...notes].reverse();

  const act = async (action: 'archive' | 'restore') => {
    setBusy(true);
    try {
      await api<PageResponse>('POST', `/api/web/pages/${encodeURIComponent(pageId)}/${action}`);
      toast(action === 'archive' ? '已归档，它不再出现在看板上；Agent 也不能再更新它' : '已恢复，它回到了看板上');
      await refetch();
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const openMove = async () => {
    try {
      setMoveTree(await api<FolderTreeResponse>('GET', `/api/web/spaces/${encodeURIComponent(space.id)}/folders`));
    } catch (err) {
      toast(errorMessage(err));
    }
  };

  // 页头按正在看的这一版自己的类型和字段显示（事项和展示页之间可以互换，旧版本可能是另一种）；挂在下面的页面按当前版本
  const viewType = fm?.type === 'item' || fm?.type === 'display' ? fm.type : card.type;
  const item = viewType === 'item';
  const state = isCurrent ? card.state : (fm?.state ?? null);
  // 「已等多久」只对当前版本有意义
  const waitedSince = isCurrent && item && card.state === 'needs_you' && card.stateSince ? Date.parse(card.stateSince) : NaN;
  const links = webLinkItems(fm?.links);

  return (
    <div className="review-page live-page locked">
      <div className="review-wrap">
        <div className="review-main">
          <header className="r-header">
            <div className="r-top">
              <PageCrumbs space={space} breadcrumbs={data.page.breadcrumbs} />
            </div>
            <div className="r-head">
              <h1 tabIndex={-1}>{title}</h1>
              <div className="r-status">
                <TypeTag type={viewType} />
                {archived ? (
                  <StatusChip status="archived" />
                ) : item && state ? (
                  <StateLabel state={state} />
                ) : (
                  <MarkLabel kind="halo">展示中</MarkLabel>
                )}
              </div>
              <div className="lv-acts">
                <PageActionsMenu
                  page={data.page}
                  busy={busy}
                  onMove={() => void openMove()}
                  onArchive={() => void act('archive')}
                  onRestore={() => void act('restore')}
                />
              </div>
            </div>
            <div className="r-meta">
              <select
                className="ver"
                aria-label="切换版本"
                value={version}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  onGoVersion(v === data.page.currentVersion ? null : v);
                }}
              >
                {[...data.page.versions].reverse().map((v) => (
                  <option key={v.version} value={v.version}>
                    第 {v.version} 版{v.version === data.page.currentVersion ? '（最新）' : ''} · {formatDateTime(v.createdAt)}
                  </option>
                ))}
              </select>
              <UpdatedLine card={card} />
              {card.refresh ? <span className="faint">预期每 {card.refresh} 更新</span> : null}
            </div>
          </header>

          {archived ? (
            <div className="banner lv-banner" role="status">
              <span className="ico">
                <StatusMark kind="idle" />
              </span>
              <div className="grow">
                <b>已归档</b>
                <div className="sub">不在看板上显示，Agent 也不能再更新它。恢复后回到看板。</div>
              </div>
              <div className="acts">
                <button type="button" className="btn sm" disabled={busy} onClick={() => void act('restore')}>
                  恢复
                </button>
              </div>
            </div>
          ) : null}
          {!isCurrent ? (
            <div className="banner lv-banner" role="status">
              <span className="ico">
                <StatusMark kind="idle" />
              </span>
              <div className="grow">
                这是第 {version} 版（{formatDateTime(data.version.createdAt)}），不是最新的。
              </div>
              <div className="acts">
                <button type="button" className="btn sm primary" onClick={() => onGoVersion(null)}>
                  看最新版
                </button>
              </div>
            </div>
          ) : null}

          <section className={`lv-head plate-soft${item ? '' : ' is-display'}`} aria-label={item ? '这件事' : '概要'}>
            {fm?.summary ? (
              <div className="lv-sec">
                <div className="ov-label">{item ? '现状' : '摘要'}</div>
                <p className="lv-head-summary">{fm.summary}</p>
              </div>
            ) : null}
            {item && fm?.stage && fm.stage.steps.length > 0 ? (
              <div className="lv-sec">
                <div className="ov-label">进行到哪一步</div>
                <StageMini stage={fm.stage} />
              </div>
            ) : null}
            {item && fm?.project ? <ProjectPanel project={fm.project} /> : null}
            {item && (fm?.next || fm?.due || Number.isFinite(waitedSince)) ? (
              <div className="lv-sec lv-head-next">
                {fm?.next ? (
                  <p className="lv-next">
                    <span className="lv-k">下一步</span>
                    {fm.next}
                  </p>
                ) : null}
                <div className="lv-facts">
                  {fm?.due ? <DueLine due={fm.due} state={fm.state} /> : null}
                  {Number.isFinite(waitedSince) ? <span className="lv-waited">已等 {durationText(Date.now() - waitedSince)}</span> : null}
                </div>
              </div>
            ) : null}
            {fm?.changes ? (
              <p className="lv-changes">
                <span className="lv-k">这一版</span>
                {fm.changes}
              </p>
            ) : null}
          </section>

          {parsed.blocks.length > 0 ? (
            <article className="doc">
              <div className="doc-body">
                <BriefingDocument blocks={parsed.blocks} renderDecision={noDecision} origin={origin} />
              </div>
            </article>
          ) : null}

          <div className="lv-after">
            <AgentNotesCard items={newestFirst} inList={{ count: 0, unseen: 0 }} fresh={fresh} origin={origin} onShowAnnotations={() => undefined} />

            {card.type === 'item' ? (
              <section className="lv-related" aria-label="相关页面">
                <h2 className="lv-h">挂在这件事下的方案和汇报</h2>
                {related.length > 0 ? (
                  <ul className="lv-rel-list">
                    {related.map((p) => (
                      <RelatedRow key={p.id} page={p} />
                    ))}
                  </ul>
                ) : (
                  <p className="lv-none">
                    还没有。Agent 发方案、汇报时在 front matter 里写 <span className="mono">item: {data.page.slug ?? '<这件事的 slug>'}</span>，就会挂到这里。
                  </p>
                )}
              </section>
            ) : null}

            {links.length > 0 ? (
              <section className="lv-related" aria-label="相关链接">
                <h2 className="lv-h">相关链接</h2>
                <RelatedLinkList items={links} origin={origin} />
              </section>
            ) : null}

            {card.type === 'item' ? (
              <ProjectTimeline pageId={pageId} refreshKey={`${data.page.currentVersion}:${card.lastUpdate}:${related.map((p) => `${p.id}.${p.version}.${p.status}`).join(',')}`} />
            ) : null}
          </div>
        </div>
      </div>
      {moveTree ? (
        <MoveDialog
          title={`移动「${data.page.title}」`}
          tree={moveTree.folders}
          currentId={data.page.folderId}
          onClose={() => setMoveTree(null)}
          onSubmit={async (folderId) => {
            await api<PageResponse>('POST', `/api/web/pages/${encodeURIComponent(pageId)}/move`, { folderId });
            toast('已移动');
            await refetch();
          }}
        />
      ) : null}
    </div>
  );
}
