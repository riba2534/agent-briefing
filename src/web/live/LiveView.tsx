/**
 * 活页（事项、展示页）的阅读视图（/p/:pageId，页面当前是活页时由 ReviewPage 换成它）。
 * 没有提交栏、作答和结论，也不能写批注：页头是卡片字段（事项）或标题、摘要、更新时间（展示页），
 * 下面依次是正文（和批阅页同一套渲染 BriefingDocument）、Agent 的进展（新的在上）、挂在这件事下的方案和汇报、相关链接。
 * 能看历史版本；机主能移动、归档、恢复（页面列表同一个菜单）。
 */
import { Fragment, useCallback, useState } from 'react';
import { Link } from 'react-router';
import type { ParsedBriefing } from '../../shared/briefing/types';
import type { FolderTreeResponse, PageDetailResponse, PageResponse, RelatedPageDTO } from '../../shared/web-api';
import { api, errorMessage } from '../api';
import { MoveDialog } from '../components/dialogs';
import { PageActionsMenu } from '../components/PageActions';
import { pageHref, spaceHref } from '../pages/lib/space-view';
import { AgentNotesCard, useNotesSeen } from '../review/AgentNotes';
import { BriefingDocument } from '../review/markdown';
import { needsDestinationLabel } from '../review/links';
import { SafeAnchor, webLinkItems } from '../review/note-text';
import { durationText } from '../../shared/live';
import { formatDateTime } from '../ui/format';
import { useForegroundRefresh } from '../ui/foreground';
import { MarkLabel, StatusChip, StatusMark, VerdictChip } from '../ui/StatusChip';
import { useToast } from '../ui/toast';
import { DueLine, LiveTag, StageMini, StateLabel, UpdatedLine } from './parts';
import '../styles/board.css';

export interface LiveViewProps {
  data: PageDetailResponse & { live: NonNullable<PageDetailResponse['live']> };
  parsed: ParsedBriefing;
  /** 切换到某个版本；null 表示最新版。 */
  onGoVersion: (version: number | null) => void;
  /** 回到前台、归档恢复移动之后取到了新详情：原地换上。 */
  onFreshDetail: (detail: PageDetailResponse) => void;
}

/** 正文里的选择题：活页不能有（发布时就拒收），万一有也不显示题目卡片。 */
const noDecision = () => null;

/** 挂在这件事下的一份方案或汇报：状态（或结论）、标题、摘要。 */
function RelatedRow({ page }: { page: RelatedPageDTO }) {
  return (
    <li>
      <Link className="lv-rel glass-row" to={pageHref(page.id)}>
        <span className="lv-rel-status">
          {page.verdict ? <VerdictChip verdict={page.verdict} type={page.type} /> : <StatusChip status={page.status} type={page.type} />}
        </span>
        <span className="lv-rel-main">
          <span className="lv-rel-title">
            {page.type === 'report' ? <span className="chip type-tag">汇报</span> : null}
            {page.title || '（无标题）'}
          </span>
          {page.summary ? <span className="lv-rel-sum">{page.summary}</span> : null}
        </span>
      </Link>
    </li>
  );
}

export function LiveView({ data, parsed, onGoVersion, onFreshDetail }: LiveViewProps) {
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

  const refetch = useCallback(async () => {
    const query = isCurrent ? '' : `?version=${version}`;
    onFreshDetail(await api<PageDetailResponse>('GET', `/api/web/pages/${encodeURIComponent(pageId)}${query}`));
  }, [isCurrent, version, pageId, onFreshDetail]);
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

  const item = card.type === 'item';
  const waitedSince = item && card.state === 'needs_you' && card.stateSince ? Date.parse(card.stateSince) : NaN;
  const links = webLinkItems(fm?.links);

  return (
    <div className="review-page live-page locked">
      <div className="review-wrap">
        <div className="review-main">
          <header className="r-header">
            <div className="r-top">
              <nav className="crumbs" aria-label="所在位置">
                <Link to={spaceHref(space.id, { kind: 'all' })}>{space.name}</Link>
                {data.page.breadcrumbs.map((b) => (
                  <Fragment key={b.id}>
                    <span className="sep" aria-hidden="true">
                      /
                    </span>
                    <Link to={spaceHref(space.id, { kind: 'folder', id: b.id })}>{b.name}</Link>
                  </Fragment>
                ))}
              </nav>
            </div>
            <div className="r-head">
              <h1 tabIndex={-1}>{title}</h1>
              <div className="r-status">
                <LiveTag type={card.type} />
                {archived ? (
                  <StatusChip status="archived" />
                ) : item && card.state ? (
                  <StateLabel state={card.state} />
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
                  {isCurrent && Number.isFinite(waitedSince) ? <span className="lv-waited">已等 {durationText(Date.now() - waitedSince)}</span> : null}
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

            {item ? (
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
                <ul className="rp-links">
                  {links.map(({ key, link, text }) => (
                    <li key={key}>
                      <SafeAnchor link={link} origin={origin} className="rp-link glass-row">
                        <span className="rp-link-text">{text}</span>
                        {needsDestinationLabel(text, link) ? <span className="link-domain">（{link.display}）</span> : null}
                      </SafeAnchor>
                    </li>
                  ))}
                </ul>
              </section>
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
