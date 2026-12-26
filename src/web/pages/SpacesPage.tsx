import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/toast';
import type { SpaceDTO } from '../../shared/web-api';
import { AppShell } from '../components/AppShell';
import { useApiGet, usePageTitle } from '../components/hooks';
import { FormFooter, useGuardedClose, useInitialFocus } from '../components/dialogs';
import { IconPlus } from '../components/icons';
import { SpaceNotesLine } from '../components/NotesHint';
import { Loading, LoadError } from '../components/StateViews';
import { StatusMark } from '../ui/StatusChip';
import { homeDashboard, pendingSplit, pendingSummary, SPACE_DESC_MAX, SPACE_NAME_MAX, spaceHref } from './lib/space-view';
import { InstallHint } from '../pwa/install';
import { reportPendingSpaces } from '../pwa/badge';
import { useForegroundRefresh } from '../ui/foreground';

/** 新建空间弹窗：名称、说明。成功后进入新空间。 */
function NewSpaceDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (space: SpaceDTO) => void }) {
  const formId = useId();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose(onClose, busy);
  const nameRef = useRef<HTMLInputElement>(null);
  useInitialFocus(nameRef);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const n = name.trim();
    if (!n) {
      setError('请填写空间名称');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ space: SpaceDTO }>('POST', '/api/web/spaces', { name: n, description: description.trim() });
      onCreated(res.space);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="新建空间"
      onClose={close}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="创建" busyLabel="创建中…" />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)}>
        <p className="muted dialog-text">每个空间有自己的目录、页面和 API key，空间之间互不可见。</p>
        <label className="field">
          <span>名称</span>
          <input
            ref={nameRef}
            className="input"
            value={name}
            maxLength={SPACE_NAME_MAX}
            placeholder="例如：个人基础设施"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="field">
          <span>说明（可选）</span>
          <input
            className="input"
            value={description}
            maxLength={SPACE_DESC_MAX}
            placeholder="这个空间放哪类方案"
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

/**
 * 空间卡片：上面一小块色板承载待处理数（琥珀点 + 大数字），下面是名称、说明和统计。
 * 只有方案时写「待批阅」，只有汇报时写「待阅」，两类都有时小字分开写「3 份待批阅 · 2 份待阅」、大数字是合计。
 * 旧服务端没有 pendingReports 时照旧只写「待批阅」和总数。
 */
export function SpaceCard({ space }: { space: SpaceDTO }) {
  const c = space.counts;
  const hot = c.pending > 0;
  const split = pendingSplit(c);
  const label = !split || split.reports === 0 ? '待批阅' : split.plans === 0 ? '待阅' : pendingSummary(c);
  const quiet = c.reviewed > 0 ? `${c.reviewed} 份等 Agent 取走` : c.pages > 0 ? '都处理完了' : '还没有页面';
  return (
    <Link to={spaceHref(space.id, { kind: 'all' })} className="space-card">
      <div className={`sc-plate plate-soft${hot ? ' is-hot' : ''}`}>
        {hot ? (
          <>
            <span className="sc-label">
              <StatusMark kind="needs" />
              {label}
            </span>
            <span className="sc-big">
              <span className="sc-num">{c.pending}</span>
              <span className="sc-unit">份</span>
            </span>
            {c.reviewed > 0 ? (
              <span className="sc-side">
                <StatusMark kind="halo" />
                {c.reviewed} 份等 Agent 取走
              </span>
            ) : null}
          </>
        ) : (
          <>
            <span className="sc-label">
              <StatusMark kind="done" />
              没有待批阅
            </span>
            <span className="sc-quiet">{quiet}</span>
          </>
        )}
      </div>
      <div className="sc-body">
        <h3 className="sc-name">{space.name}</h3>
        {space.description ? <p className="sc-desc">{space.description}</p> : <p className="sc-desc is-empty">没有说明</p>}
        <div className="sc-stats">
          <span>
            <b>{c.pages}</b> 个页面
          </span>
          <span>
            <b>{c.folders}</b> 个目录
          </span>
          <span>
            <b>{c.keys}</b> 个 key
          </span>
        </div>
        {/* 有工作台时等你定几件看工作台，这里不再另报一个数 */}
        <SpaceItemsLine counts={homeDashboard(space.dashboards) === null ? c : { items: c.items }} />
        <SpaceNotesLine count={c.unseenNotes} />
      </div>
    </Link>
  );
}

/**
 * 空间卡片上的事项：「事项 3 件 · 等你 1 件」（没完结的事项，等你的用琥珀点）。没有事项（或旧服务端）时不显示。
 * 卡片本身点了进空间，默认落在工作台；没有工作台、有事项或展示页时落在看板。
 */
export function SpaceItemsLine({ counts }: { counts: Pick<SpaceDTO['counts'], 'items' | 'itemsNeedYou'> }) {
  const items = counts.items ?? 0;
  if (items <= 0) return null;
  const needsYou = counts.itemsNeedYou ?? 0;
  return (
    <p className="sc-items">
      <span>
        事项 <b>{items}</b> 件
      </span>
      {needsYou > 0 ? (
        <span className="sc-items-hot">
          <StatusMark kind="needs" />
          等你 <b>{needsYou}</b> 件
        </span>
      ) : null}
    </p>
  );
}

/** 新用户还没有空间：左边一句话和按钮，右边三步。 */
function SpacesEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <section className="spaces-empty plate-soft">
      <div className="se-text">
        <h2>还没有项目空间</h2>
        <p>空间是放页面的地方。用起来分三步：</p>
        <button type="button" className="btn primary lg" onClick={onCreate}>
          <IconPlus /> 新建空间
        </button>
      </div>
      <ol className="se-steps">
        <li>
          <span className="se-n" aria-hidden="true">
            1
          </span>
          <span>新建一个空间，比如「个人基础设施」。</span>
        </li>
        <li>
          <span className="se-n" aria-hidden="true">
            2
          </span>
          <span>在空间设置里新建 API key，把弹窗里「交给 Agent 的说明」发给你的 Agent。</span>
        </li>
        <li>
          <span className="se-n" aria-hidden="true">
            3
          </span>
          <span>Agent 把需要你拍板的方案发成页面，你在这里批阅。</span>
        </li>
      </ol>
    </section>
  );
}

/** 空间列表（/）。 */
export default function SpacesPage() {
  usePageTitle('我的项目空间');
  const navigate = useNavigate();
  const toast = useToast();
  const spaces = useApiGet<{ items: SpaceDTO[] }>('/api/web/spaces');
  // 回到前台、恢复联网时重新取（卡片上的数字跟着变）；旧数据留到新数据回来
  useForegroundRefresh(spaces.reload);
  const [creating, setCreating] = useState(false);
  // 应用角标（只在支持的平台上显示）直接用这份列表的待批阅数
  useEffect(() => {
    if (spaces.data) reportPendingSpaces(spaces.data.items);
  }, [spaces.data]);

  const onCreated = (space: SpaceDTO) => {
    setCreating(false);
    toast(`已创建空间「${space.name}」`);
    navigate(spaceHref(space.id, { kind: 'all' }));
  };

  const empty = !!spaces.data && spaces.data.items.length === 0;
  let body;
  if (spaces.data) {
    const items = spaces.data.items;
    body =
      items.length === 0 ? (
        <SpacesEmpty onCreate={() => setCreating(true)} />
      ) : (
        <div className="grid-spaces">
          {items.map((s) => (
            <SpaceCard key={s.id} space={s} />
          ))}
          <button type="button" className="space-card new" onClick={() => setCreating(true)}>
            <span className="new-ico" aria-hidden="true">
              <IconPlus />
            </span>
            新建空间
          </button>
        </div>
      );
  } else if (spaces.error) {
    body = <LoadError error={spaces.error} onRetry={spaces.reload} />;
  } else {
    body = <Loading />;
  }

  return (
    <AppShell>
      <div className="page-pad">
        <header className="page-head">
          <div className="page-head-text">
            <h1 className="page-title">我的项目空间</h1>
            <p className="page-lead">每个空间有自己的目录、页面和 API key，空间之间互不可见。</p>
          </div>
          {spaces.data && !empty ? (
            <button type="button" className="btn primary" onClick={() => setCreating(true)}>
              <IconPlus /> 新建空间
            </button>
          ) : null}
        </header>
        {body}
        {/* 安装提示放在空间卡片下面：不挡住要批阅的内容，往下翻一屏就能看到 */}
        {spaces.data ? <InstallHint /> : null}
      </div>
      {creating ? <NewSpaceDialog onClose={() => setCreating(false)} onCreated={onCreated} /> : null}
    </AppShell>
  );
}
