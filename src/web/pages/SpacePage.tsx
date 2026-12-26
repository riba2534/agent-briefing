import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useMatch, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, errorMessage, errorStatus } from '../api';
import { useToast } from '../ui/toast';
import { useForegroundRefresh } from '../ui/foreground';
import { checkFolderName } from '../../shared/folder-path';
import type {
  BoardResponse,
  FolderNodeDTO,
  FolderTreeResponse,
  PageListItemDTO,
  PageListResponse,
  PageResponse,
  PageTypeFilter,
  SpaceDTO,
} from '../../shared/web-api';
import { AppShell } from '../components/AppShell';
import { Crumbs } from '../components/Crumbs';
import { ConfirmDialog, MoveDialog, TextInputDialog } from '../components/dialogs';
import { FolderTree } from '../components/FolderTree';
import { dashboardName } from '../dashboard/name';
import { dashboardPath } from '../dashboard/url';
import { useApiGet, usePageTitle, type ApiResource } from '../components/hooks';
import {
  IconArchive,
  IconClock,
  IconDashboard,
  IconFolder,
  IconInbox,
  IconMenu,
  IconTray,
  IconMove,
  IconPencil,
  IconPlus,
  IconSearch,
  IconSettings,
  IconStack,
  IconTrash,
} from '../components/icons';
import { PageList } from '../components/PageList';
import { BoardPane } from '../live/BoardPane';
import { EmptyState, Loading, LoadError, SpaceNotReady } from '../components/StateViews';
import { StatusMark } from '../ui/StatusChip';
import { findFolder, folderTrail } from './lib/folders';
import {
  boardHref,
  boardName,
  emptyListText,
  homeDashboard,
  landingHref,
  listHref,
  pageListPath,
  parseScope,
  parseStatus,
  parseType,
  pendingSummary,
  pendingWord,
  liveInView,
  reportsInView,
  spaceHref,
  spaceSettingsHref,
  statusTabs,
  statusWording,
  typeTabs,
  viewTitle,
  type FolderScope,
  type StatusFilter,
} from './lib/space-view';

type Dialog =
  | { kind: 'newFolder'; parent: FolderNodeDTO | null }
  | { kind: 'renameFolder'; folder: FolderNodeDTO }
  | { kind: 'moveFolder'; folder: FolderNodeDTO }
  | { kind: 'deleteFolder'; folder: FolderNodeDTO }
  | { kind: 'movePage'; page: PageListItemDTO };

/**
 * 空间（/s/:spaceId）：左侧视图和目录树，右侧按状态分标签（有汇报时还能按类型筛选）的页面列表；
 * /s/:spaceId/board 右侧是看板。地址不带参数时，空间有工作台就换到工作台；没有工作台、有事项或展示页的，从别处进来落在看板。
 */
export default function SpacePage() {
  const { spaceId = '' } = useParams();
  // 换空间时整体重建，展开状态、弹窗等都从头开始；在同一个空间里切看板和列表不重建（两个地址是同一个组件）
  return <SpaceView key={spaceId} spaceId={spaceId} />;
}

function SpaceView({ spaceId }: { spaceId: string }) {
  const [params] = useSearchParams();
  const { search, key: visit } = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const onBoard = useMatch('/s/:spaceId/board') !== null;
  const scope = parseScope(params.get('folder'));
  const status = parseStatus(params.get('status'));
  const type = parseType(params.get('type'));
  const enc = encodeURIComponent(spaceId);

  const space = useApiGet<{ space: SpaceDTO }>(`/api/web/spaces/${enc}`);
  const tree = useApiGet<FolderTreeResponse>(`/api/web/spaces/${enc}/folders`);
  const list = useApiGet<PageListResponse>(onBoard ? null : pageListPath(spaceId, scope, status, type));
  const board = useApiGet<BoardResponse>(onBoard ? `/api/web/spaces/${enc}/board` : null);

  // 这次打开（location.key）要不要换到工作台、看板，空间拿到时定一次：列表看到一半 Agent 发来第一份快照，回到前台重新取也不会被带走
  const [landing, setLanding] = useState<{ visit: string; to: string | null } | null>(null);
  if (space.data && landing?.visit !== visit) {
    setLanding({ visit, to: onBoard ? null : landingHref(space.data.space, search, landing === null) });
  }

  // 这个空间用到了汇报：显示类型筛选、待处理改用两类都通顺的说法。见过一次就一直算（换状态标签页时筛选不忽隐忽现）
  const [reportsSeen, setReportsSeen] = useState(false);
  const reportsNow = reportsInView(list.data, type, space.data?.space.counts.pendingReports);
  if (reportsNow && !reportsSeen) setReportsSeen(true);
  const hasReports = reportsSeen || reportsNow;

  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const sideRef = useRef<HTMLElement>(null);
  // 回到前台、恢复联网时重新取这一屏：空间（侧栏的数字）、目录树（目录旁的数字）、列表（含状态标签上的数字）。
  // 旧数据留到新数据回来，展开的目录、打开的抽屉和弹窗都不变。侧栏的目录树没加载出来（断网）时也靠它在联网后再拉一次
  const reloadAll = () => {
    space.reload();
    tree.reload();
    if (onBoard) board.reload();
    else list.reload();
  };
  useForegroundRefresh(reloadAll);

  const activeFolderId = scope.kind === 'folder' ? scope.id : null;
  const folders = tree.data?.folders ?? null;

  // 打开某个目录时，把它和它的上级都展开
  useEffect(() => {
    if (!folders || !activeFolderId) return;
    const trail = folderTrail(folders, activeFolderId);
    if (!trail) return;
    setExpanded((prev) => {
      if (trail.every((n) => prev.has(n.id))) return prev;
      const next = new Set(prev);
      for (const n of trail) next.add(n.id);
      return next;
    });
  }, [folders, activeFolderId]);

  // 收起抽屉：焦点还在（随后被隐藏的）侧栏里或已经丢了时，还给「打开目录」按钮。宽屏上这个按钮不显示，focus 不起作用
  const drawerBtnRef = useRef<HTMLButtonElement>(null);
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false);
    // 等 React 提交完（抽屉已隐藏）再处理；用 setTimeout 而不是 requestAnimationFrame，后台标签页里也会执行
    window.setTimeout(() => {
      const active = document.activeElement;
      if (!active || active === document.body || sideRef.current?.contains(active)) drawerBtnRef.current?.focus({ preventScroll: true });
    }, 0);
  }, []);

  // 手机抽屉：打开时焦点进抽屉，Esc 关闭
  useEffect(() => {
    if (!drawerOpen) return;
    const side = sideRef.current;
    (side?.querySelector<HTMLElement>('a[aria-current="page"]') ?? side?.querySelector<HTMLElement>('a'))?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeDrawer();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, closeDrawer]);

  const toggle = useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const spaceData = space.data?.space ?? null;
  usePageTitle(spaceData?.name);

  if (!spaceData) return <SpaceNotReady error={space.error} onRetry={space.reload} />;
  if (landing?.to) {
    return (
      <AppShell space={{ id: spaceData.id, name: spaceData.name }}>
        <Navigate to={landing.to} replace />
        <Loading block />
      </AppShell>
    );
  }

  const reloadStructure = () => {
    space.reload();
    tree.reload();
  };

  const archive = async (page: PageListItemDTO, action: 'archive' | 'restore') => {
    setBusyId(page.id);
    try {
      await api<PageResponse>('POST', `/api/web/pages/${encodeURIComponent(page.id)}/${action}`);
      toast(action === 'archive' ? `已归档「${page.title}」，可以在「已归档」里恢复` : `已恢复「${page.title}」`);
      reloadAll();
    } catch (err) {
      toast(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const c = spaceData.counts;
  const pendingTitle = pendingSummary(c);
  const inAllView = scope.kind === 'all' && !onBoard;
  const viewOn = (s: StatusFilter) =>
    inAllView && (s === 'all' ? !['pending', 'reviewed', 'archived'].includes(status) : status === s);
  // 有工作台时等你定的事都在工作台上，看板上的事项可能早就过时，不拿它的数字喊人
  const home = homeDashboard(spaceData.dashboards);
  const needsYou = home === null ? (c.itemsNeedYou ?? 0) : 0;
  const dashboards = [...(spaceData.dashboards ?? [])].sort((a, b) => Number(b.slug === home) - Number(a.slug === home));

  const sidebar = (
    <aside className="sidebar" aria-label="空间导航" ref={sideRef}>
      <Link to={spaceHref(spaceId, { kind: 'all' })} className="side-space" onClick={closeDrawer} title={spaceData.name}>
        <span className="label">{spaceData.name}</span>
      </Link>
      <div className="side-title">视图</div>
      <div className="side-group">
        {dashboards.map((d) => (
          <Link key={d.slug} to={dashboardPath(spaceId, d.slug)} className="side-link">
            <IconDashboard className="side-ico" />
            <span className="label">{dashboardName(d.slug)}</span>
          </Link>
        ))}
        <Link
          to={boardHref(spaceId)}
          className={`side-link${onBoard ? ' on' : ''}`}
          aria-current={onBoard ? 'page' : undefined}
          onClick={closeDrawer}
        >
          <IconTray className="side-ico" />
          <span className="label">{boardName(spaceData.dashboards)}</span>
          {needsYou > 0 ? (
            <span className="count hot" title={`${needsYou} 件事在等你`}>
              {needsYou}
            </span>
          ) : null}
        </Link>
        <Link
          to={listHref(spaceData, { kind: 'all' })}
          className={`side-link${viewOn('all') ? ' on' : ''}`}
          aria-current={viewOn('all') ? 'page' : undefined}
          onClick={closeDrawer}
        >
          <IconStack className="side-ico" />
          <span className="label">全部页面</span>
          <span className="count">{c.pages}</span>
        </Link>
        <Link
          to={spaceHref(spaceId, { kind: 'all' }, 'pending')}
          className={`side-link${viewOn('pending') ? ' on' : ''}`}
          aria-current={viewOn('pending') ? 'page' : undefined}
          onClick={closeDrawer}
        >
          <IconInbox className="side-ico" />
          <span className="label">{pendingWord(hasReports ? 'mixed' : 'plan')}</span>
          <span className={`count${c.pending > 0 ? ' hot' : ''}`} title={pendingTitle || undefined}>
            {c.pending}
          </span>
        </Link>
        <Link
          to={spaceHref(spaceId, { kind: 'all' }, 'reviewed')}
          className={`side-link${viewOn('reviewed') ? ' on' : ''}`}
          aria-current={viewOn('reviewed') ? 'page' : undefined}
          onClick={closeDrawer}
        >
          <IconClock className="side-ico" />
          <span className="label">等 Agent 取走</span>
          <span className="count">{c.reviewed}</span>
        </Link>
      </div>
      <div className="side-title with-action">
        <span>目录</span>
        <button type="button" className="side-add" aria-label="新建目录" onClick={() => setDialog({ kind: 'newFolder', parent: null })}>
          <IconPlus /> 新建
        </button>
      </div>
      {folders ? (
        <FolderTree
          spaceId={spaceId}
          tree={folders}
          rootPageCount={tree.data?.rootPageCount ?? 0}
          activeId={scope.kind === 'root' ? 'root' : activeFolderId}
          expanded={expanded}
          onToggle={toggle}
          onNavigate={closeDrawer}
          pendingWord={pendingWord(hasReports ? 'mixed' : 'plan')}
        />
      ) : tree.error ? (
        <div className="side-note error-text" role="alert">
          目录加载失败{' '}
          <button type="button" className="link-btn" onClick={tree.reload}>
            重试
          </button>
        </div>
      ) : (
        <div className="side-note faint">加载中…</div>
      )}
      <div className="side-title">空间</div>
      <div className="side-group">
        <Link to={spaceSettingsHref(spaceId, 'keys')} className="side-link" onClick={closeDrawer}>
          <IconSettings className="side-ico" />
          <span className="label">API key 与设置</span>
        </Link>
        <Link
          to={spaceHref(spaceId, { kind: 'all' }, 'archived')}
          className={`side-link${viewOn('archived') ? ' on' : ''}`}
          aria-current={viewOn('archived') ? 'page' : undefined}
          onClick={closeDrawer}
        >
          <IconArchive className="side-ico" />
          <span className="label">已归档</span>
          <span className="count">{c.archived}</span>
        </Link>
      </div>
    </aside>
  );

  const drawerButton = (
    <button
      ref={drawerBtnRef}
      type="button"
      className="icon-btn drawer-btn"
      aria-label={drawerOpen ? '关闭目录' : '打开目录'}
      aria-expanded={drawerOpen}
      onClick={() => (drawerOpen ? closeDrawer() : setDrawerOpen(true))}
    >
      <IconMenu />
    </button>
  );

  return (
    <AppShell space={{ id: spaceData.id, name: spaceData.name }} leading={drawerButton}>
      <div className={`space-layout${drawerOpen ? ' drawer-on' : ''}`}>
        {sidebar}
        <div className="drawer-mask" onClick={closeDrawer} aria-hidden="true" />
        <div className="main-pane">
          {onBoard ? (
            <BoardPane spaceId={spaceId} space={spaceData} board={board} />
          ) : (
            <MainPane
              spaceId={spaceId}
              space={spaceData}
              scope={scope}
              status={status}
              type={type}
              hasReports={hasReports}
              folders={folders}
              treeLoading={tree.loading}
              list={list}
              busyId={busyId}
              onDialog={setDialog}
              onArchive={(p) => void archive(p, 'archive')}
              onRestore={(p) => void archive(p, 'restore')}
              onNotEmpty={() => toast('目录里还有页面（含已归档）或子目录，移走后才能删除')}
            />
          )}
        </div>
      </div>

      {dialog?.kind === 'newFolder' ? (
        <TextInputDialog
          title={dialog.parent ? `在「${dialog.parent.name}」下新建子目录` : '新建目录'}
          label="目录名"
          placeholder="例如：备份"
          maxLength={64}
          submitText="创建"
          validate={checkFolderName}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            await api('POST', `/api/web/spaces/${enc}/folders`, { parentId: dialog.parent?.id ?? null, name });
            toast(`已新建目录「${name}」`);
            reloadStructure();
          }}
        />
      ) : null}
      {dialog?.kind === 'renameFolder' ? (
        <TextInputDialog
          title="重命名目录"
          label="目录名"
          initial={dialog.folder.name}
          maxLength={64}
          submitText="保存"
          validate={checkFolderName}
          onClose={() => setDialog(null)}
          onSubmit={async (name) => {
            if (name === dialog.folder.name) return;
            await api('PATCH', `/api/web/folders/${encodeURIComponent(dialog.folder.id)}`, { name });
            toast('已重命名');
            reloadAll();
          }}
        >
          <p className="muted dialog-text">目录里的页面和子目录跟着改路径。之后 Agent 新建页面时如果还写旧路径，会重新建出一个旧名字的目录。</p>
        </TextInputDialog>
      ) : null}
      {dialog?.kind === 'moveFolder' ? (
        <MoveDialog
          title={`移动目录「${dialog.folder.name}」`}
          tree={folders ?? []}
          currentId={dialog.folder.parentId}
          excludeId={dialog.folder.id}
          onClose={() => setDialog(null)}
          onSubmit={async (parentId) => {
            await api('PATCH', `/api/web/folders/${encodeURIComponent(dialog.folder.id)}`, { parentId });
            toast('目录已移动');
            reloadAll();
          }}
        />
      ) : null}
      {dialog?.kind === 'deleteFolder' ? (
        <ConfirmDialog
          title="删除目录"
          confirmText="删除"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            const f = dialog.folder;
            await api('DELETE', `/api/web/folders/${encodeURIComponent(f.id)}`);
            toast(`已删除目录「${f.name}」`);
            navigate(spaceHref(spaceId, f.parentId ? { kind: 'folder', id: f.parentId } : { kind: 'root' }), { replace: true });
            reloadStructure();
          }}
        >
          确定删除空目录「{dialog.folder.name}」吗？
        </ConfirmDialog>
      ) : null}
      {dialog?.kind === 'movePage' ? (
        <MoveDialog
          title={`移动页面「${dialog.page.title}」`}
          tree={folders ?? []}
          currentId={dialog.page.folderId}
          onClose={() => setDialog(null)}
          onSubmit={async (folderId) => {
            await api<PageResponse>('POST', `/api/web/pages/${encodeURIComponent(dialog.page.id)}/move`, { folderId });
            const target = folderId && folders ? findFolder(folders, folderId) : null;
            toast(`已移动到「${target ? target.name : '根目录'}」`);
            reloadAll();
          }}
        />
      ) : null}
    </AppShell>
  );
}

interface MainPaneProps {
  spaceId: string;
  space: SpaceDTO;
  scope: FolderScope;
  status: StatusFilter;
  /** 地址里的类型筛选 */
  type: PageTypeFilter;
  /** 这个空间用到了汇报（显示类型筛选、用两类都通顺的说法） */
  hasReports: boolean;
  folders: FolderNodeDTO[] | null;
  treeLoading: boolean;
  list: ApiResource<PageListResponse>;
  busyId: string | null;
  onDialog: (d: Dialog) => void;
  onArchive: (p: PageListItemDTO) => void;
  onRestore: (p: PageListItemDTO) => void;
  onNotEmpty: () => void;
}

function MainPane({
  spaceId,
  space,
  scope,
  status,
  type,
  hasReports,
  folders,
  treeLoading,
  list,
  busyId,
  onDialog,
  onArchive,
  onRestore,
  onNotEmpty,
}: MainPaneProps) {
  const folder = scope.kind === 'folder' && folders ? findFolder(folders, scope.id) : null;
  const trail = scope.kind === 'folder' && folders ? (folderTrail(folders, scope.id) ?? []) : [];

  // 目录已被删除或不属于这个空间
  if (scope.kind === 'folder' && ((folders && !treeLoading && !folder) || errorStatus(list.error) === 404)) {
    return (
      <EmptyState
        icon={<IconSearch />}
        title="找不到这个目录"
        actions={
          <Link to={spaceHref(spaceId, { kind: 'root' })} className="btn">
            回到根目录
          </Link>
        }
      >
        目录可能已被删除或移动。
      </EmptyState>
    );
  }

  const counts = list.data?.counts;
  // 有汇报或者有事项、展示页时显示类型筛选
  // 有汇报、有事项或展示页、或者地址里已经在筛类型（要能点回「全部」）时显示类型筛选
  const typeCounts = hasReports || type !== 'all' || liveInView(list.data ?? null, type) ? list.data?.typeCounts : undefined;
  const viewWording = hasReports ? 'mixed' : 'plan';
  const tabWording = statusWording(type, hasReports);

  // 面包屑：空间 / 上级目录… / 当前
  const crumbs: { to?: string; label: string }[] = [{ to: spaceHref(spaceId, { kind: 'all' }), label: space.name }];
  let title: string;
  let summary: string | null = null;
  if (scope.kind === 'folder') {
    trail.forEach((n, i) => {
      crumbs.push(i === trail.length - 1 ? { label: n.name } : { to: spaceHref(spaceId, { kind: 'folder', id: n.id }), label: n.name });
    });
    title = folder?.name ?? '';
    if (counts && folder) summary = `${counts.all} 个页面 · ${folder.children.length} 个子目录`;
  } else if (scope.kind === 'root') {
    crumbs.push({ label: '根目录' });
    title = '根目录';
    if (counts && folders) summary = `${counts.all} 个页面 · ${folders.length} 个目录`;
  } else {
    title = viewTitle(status, viewWording);
    crumbs.push({ label: title });
    if (counts) summary = `${status === 'all' ? counts.all : counts[status]} 个页面`;
  }

  // 目录操作
  let actions: ReactNode = null;
  if (folder) {
    const empty = folder.children.length === 0 && !!counts && counts.all === 0 && counts.archived === 0;
    actions = (
      <>
        <button type="button" className="btn sm ghost" onClick={() => onDialog({ kind: 'renameFolder', folder })}>
          <IconPencil /> 重命名
        </button>
        <button type="button" className="btn sm ghost" onClick={() => onDialog({ kind: 'moveFolder', folder })}>
          <IconMove /> 移动
        </button>
        <button
          type="button"
          className="btn sm ghost"
          disabled={!counts}
          title="只能删除空目录"
          onClick={() => (empty ? onDialog({ kind: 'deleteFolder', folder }) : onNotEmpty())}
        >
          <IconTrash /> 删除
        </button>
        <button type="button" className="btn sm" onClick={() => onDialog({ kind: 'newFolder', parent: folder })}>
          <IconPlus /> 子目录
        </button>
      </>
    );
  } else if (scope.kind === 'root') {
    actions = (
      <button type="button" className="btn sm" onClick={() => onDialog({ kind: 'newFolder', parent: null })}>
        <IconPlus /> 新建目录
      </button>
    );
  }

  // 列表内容
  let listBody: ReactNode;
  if (list.data && counts) {
    const subfolders = status === 'all' ? (folder ? folder.children : scope.kind === 'root' ? (folders ?? []) : []) : [];
    const pages = list.data.items;
    const spaceEmpty = space.counts.pages === 0 && space.counts.archived === 0;
    if (subfolders.length === 0 && pages.length === 0) {
      listBody =
        spaceEmpty && scope.kind === 'all' ? (
          <EmptyState
            icon={<IconStack />}
            title="这个空间还没有页面"
            actions={
              <Link to={spaceSettingsHref(spaceId, 'keys')} className="btn primary">
                {space.counts.keys > 0 ? '管理 API key' : '去新建 API key'}
              </Link>
            }
          >
            页面只能由 Agent 通过 API 创建。
            {space.counts.keys > 0
              ? `空间里已有 ${space.counts.keys} 个 API key，把新建 key 时的「交给 Agent 的说明」发给 Agent，它发布的页面会出现在这里。`
              : '先新建一个 API key，把「交给 Agent 的说明」发给你的 Agent，它发布的页面会出现在这里。'}
          </EmptyState>
        ) : (
          <EmptyState
            compact
            icon={status === 'pending' ? <StatusMark kind="done" /> : folder ? <IconFolder /> : <IconStack />}
            title={emptyListText(status, type, tabWording)}
          >
            {folder && status === 'all' ? (
              <>
                Agent 发布页面时把 front matter 的 path 写成 <span className="mono">{folder.path}</span>，页面就会放进这个目录。
              </>
            ) : null}
          </EmptyState>
        );
    } else {
      listBody = (
        <PageList
          folders={subfolders}
          pages={pages}
          showPath={scope.kind === 'all'}
          pendingWord={pendingWord(viewWording)}
          folderHref={(id) => spaceHref(spaceId, { kind: 'folder', id })}
          onMove={(page) => onDialog({ kind: 'movePage', page })}
          onArchive={onArchive}
          onRestore={onRestore}
          busyId={busyId}
        />
      );
    }
  } else if (list.error) {
    listBody = <LoadError compact error={list.error} onRetry={list.reload} />;
  } else {
    listBody = <Loading />;
  }

  return (
    <>
      <Crumbs items={crumbs} />
      <div className="pane-head">
        <div className="pane-title">
          <h1>{title}</h1>
          {summary ? <span className="pane-sum">{summary}</span> : null}
        </div>
        {actions ? <div className="pane-actions">{actions}</div> : null}
      </div>
      {counts ? (
        <div className={`pane-bar${typeCounts ? ' has-type' : ''}`}>
          <div className="seg status-seg" role="tablist" aria-label="按状态筛选">
            {statusTabs(counts, status, tabWording).map((t) => (
              <Link
                key={t.key}
                role="tab"
                aria-selected={t.key === status}
                className={t.key === status ? 'on' : undefined}
                to={listHref(space, scope, t.key, type)}
              >
                {t.label}
                <span className={`n${t.key === 'pending' && t.count > 0 ? ' hot' : ''}`}>{t.count}</span>
              </Link>
            ))}
          </div>
          {typeCounts ? (
            <div className="seg type-seg" role="group" aria-label="按类型筛选">
              {typeTabs(typeCounts, type).map((t) => (
                <Link
                  key={t.key}
                  aria-current={t.key === type ? 'true' : undefined}
                  className={t.key === type ? 'on' : undefined}
                  to={listHref(space, scope, status, t.key)}
                >
                  {t.label}
                  <span className="n">{t.count}</span>
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {listBody}
      <p className="pane-foot">
        页面只能由 Agent 通过 API 创建和更新；这里可以移动、归档页面，管理目录。
        <Link to={spaceSettingsHref(spaceId, 'keys')}>API key 与设置</Link>
      </p>
    </>
  );
}
