import { useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, errorMessage } from '../api';
import { useSession } from '../session';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/toast';
import { copyWithToast } from '../ui/clipboard';
import { formatDateTime, formatRelative } from '../ui/format';
import type { ApiKeyDTO, CreateApiKeyResponse, SpaceDTO } from '../../shared/web-api';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog, FormFooter, useGuardedClose, useInitialFocus } from '../components/dialogs';
import { useApiGet, usePageTitle } from '../components/hooks';
import { IconCopy, IconKey, IconPlus } from '../components/icons';
import { KeyCreated } from '../components/KeyCreated';
import { EmptyState, Loading, LoadError, SpaceNotReady } from '../components/StateViews';
import { StatusMark } from '../ui/StatusChip';
import { agentInstructions } from './lib/agent-instructions';
import { SPACE_DESC_MAX, SPACE_NAME_MAX, spaceHref, spaceSettingsHref } from './lib/space-view';

type Tab = 'overview' | 'keys';

/** 空间设置（/s/:spaceId/settings?tab=overview|keys）。 */
export default function SpaceSettingsPage() {
  const { spaceId = '' } = useParams();
  const [params] = useSearchParams();
  const tab: Tab = params.get('tab') === 'keys' ? 'keys' : 'overview';
  const enc = encodeURIComponent(spaceId);
  const space = useApiGet<{ space: SpaceDTO }>(`/api/web/spaces/${enc}`);
  const s = space.data?.space ?? null;
  usePageTitle(s ? `${s.name} · 空间设置` : '空间设置');

  if (!s) return <SpaceNotReady error={space.error} onRetry={space.reload} />;

  return (
    <AppShell space={{ id: s.id, name: s.name }}>
      <div className="settings">
        <nav className="crumbs" aria-label="位置">
          <span className="crumb">
            <Link to={spaceHref(s.id, { kind: 'all' })}>{s.name}</Link>
          </span>
          <span className="crumb">
            <span className="sep">/</span>
            <span>空间设置</span>
          </span>
        </nav>
        <h1 className="settings-title">空间设置</h1>
        <div className="seg set-tabs" role="tablist" aria-label="设置分类">
          <Link to={spaceSettingsHref(spaceId, 'overview')} role="tab" aria-selected={tab === 'overview'} className={tab === 'overview' ? 'on' : undefined}>
            概览
          </Link>
          <Link to={spaceSettingsHref(spaceId, 'keys')} role="tab" aria-selected={tab === 'keys'} className={tab === 'keys' ? 'on' : undefined}>
            API key
          </Link>
        </div>
        {tab === 'overview' ? (
          <OverviewTab key={s.updatedAt} space={s} onSaved={space.reload} />
        ) : (
          <KeysTab space={s} onChanged={space.reload} />
        )}
      </div>
    </AppShell>
  );
}

/* ---------------- 概览：名称和说明、删除空间 ---------------- */

function OverviewTab({ space, onSaved }: { space: SpaceDTO; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(space.name);
  const [description, setDescription] = useState(space.description);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const dirty = name.trim() !== space.name || description.trim() !== space.description;
  const c = space.counts;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !dirty) return;
    const n = name.trim();
    if (!n) {
      setError('空间名称不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api<{ space: SpaceDTO }>('PATCH', `/api/web/spaces/${encodeURIComponent(space.id)}`, {
        name: n,
        description: description.trim(),
      });
      toast('已保存');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="set-stack">
      <form className="card set-card" onSubmit={(e) => void save(e)}>
        <h3>基本信息</h3>
        <label className="field">
          <span>名称</span>
          <input className="input" value={name} maxLength={SPACE_NAME_MAX} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span>说明（可选）</span>
          <textarea
            className="input"
            rows={2}
            value={description}
            maxLength={SPACE_DESC_MAX}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
        <div className="card-actions">
          <button type="submit" className="btn primary" disabled={busy || !dirty}>
            {busy ? '保存中…' : '保存'}
          </button>
        </div>
      </form>

      <div className="card set-card">
        <h3>概况</h3>
        <dl className="stat-grid">
          <div>
            <dt>页面</dt>
            <dd>{c.pages}</dd>
          </div>
          <div>
            <dt>已归档</dt>
            <dd>{c.archived}</dd>
          </div>
          <div>
            <dt>目录</dt>
            <dd>{c.folders}</dd>
          </div>
          <div>
            <dt>有效 key</dt>
            <dd>{c.keys}</dd>
          </div>
        </dl>
        <p className="card-foot">创建于 {formatDateTime(space.createdAt)}</p>
      </div>

      <div className="danger-zone">
        <div className="grow">
          <h3>删除空间</h3>
          <p>空间里的目录、页面、全部版本、批阅记录和 API key 会一起删除，不能恢复。用这个空间 key 的 Agent 之后都会收到 401。</p>
        </div>
        <button type="button" className="btn danger" onClick={() => setDeleting(true)}>
          删除这个空间
        </button>
      </div>
      {deleting ? <DeleteSpaceDialog space={space} onClose={() => setDeleting(false)} /> : null}
    </div>
  );
}

function DeleteSpaceDialog({ space, onClose }: { space: SpaceDTO; onClose: () => void }) {
  const navigate = useNavigate();
  const toast = useToast();
  const formId = useId();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const close = useGuardedClose(onClose, busy);
  const input = useRef<HTMLInputElement>(null);
  useInitialFocus(input);
  const matches = typed === space.name;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !matches) return;
    setBusy(true);
    setError(null);
    try {
      await api('DELETE', `/api/web/spaces/${encodeURIComponent(space.id)}`, { confirmName: typed });
      toast(`已删除空间「${space.name}」`);
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };
  return (
    <Modal
      title="删除空间"
      onClose={close}
      width={460}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="永久删除" busyLabel="删除中…" danger disabled={!matches} />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)}>
        <p className="muted dialog-text">
          将删除「{space.name}」里的 {space.counts.pages + space.counts.archived} 个页面、{space.counts.folders} 个目录和全部 API key，不能恢复。
        </p>
        <label className="field">
          <span>
            输入空间名称 <b className="confirm-name">{space.name}</b> 确认
          </span>
          <input
            ref={input}
            className="input"
            value={typed}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}

/* ---------------- API key ---------------- */

function KeysTab({ space, onChanged }: { space: SpaceDTO; onChanged: () => void }) {
  const toast = useToast();
  const enc = encodeURIComponent(space.id);
  const keys = useApiGet<{ items: ApiKeyDTO[] }>(`/api/web/spaces/${enc}/keys`);
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState<ApiKeyDTO | null>(null);
  const now = new Date();

  let table;
  if (keys.data) {
    table =
      keys.data.items.length === 0 ? (
        <EmptyState compact icon={<IconKey />} title="还没有 API key">
          新建一个交给 Agent，它就能在这个空间里发布页面、取回批阅结果。
        </EmptyState>
      ) : (
        <div className="key-table" role="table" aria-label="API key 列表">
          <div className="keyrow head" role="row">
            <div role="columnheader">名称</div>
            <div role="columnheader">key</div>
            <div role="columnheader">创建</div>
            <div role="columnheader">最后使用</div>
            <div role="columnheader">状态</div>
            <div role="columnheader">
              <span className="sr-only">操作</span>
            </div>
          </div>
          {keys.data.items.map((k) => {
            const revoked = !!k.revokedAt;
            return (
              <div key={k.id} className={`keyrow${revoked ? ' revoked' : ''}`} role="row">
                <div className="kname" role="cell" title={k.name}>
                  {k.name}
                </div>
                <div className="k-prefix mono" role="cell">
                  {k.prefix}…
                </div>
                <div className="k-created" role="cell" title={formatDateTime(k.createdAt)}>
                  <span className="m-label">创建 </span>
                  {formatRelative(k.createdAt, now)}
                </div>
                <div className="k-used" role="cell" title={k.lastUsedAt ? formatDateTime(k.lastUsedAt) : undefined}>
                  <span className="m-label">最后使用 </span>
                  {k.lastUsedAt ? formatRelative(k.lastUsedAt, now) : '从未使用'}
                </div>
                <div className="k-state" role="cell" title={revoked ? `吊销于 ${formatDateTime(k.revokedAt)}` : undefined}>
                  {revoked ? (
                    <span className="status is-archived">
                      <StatusMark kind="idle" />
                      已吊销
                    </span>
                  ) : (
                    <span className="status">
                      <StatusMark kind="done" />
                      有效
                    </span>
                  )}
                </div>
                <div className="k-act" role="cell">
                  {revoked ? null : (
                    <button type="button" className="btn sm danger" onClick={() => setRevoking(k)}>
                      吊销
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      );
  } else if (keys.error) {
    table = <LoadError compact error={keys.error} onRetry={keys.reload} />;
  } else {
    table = <Loading />;
  }

  return (
    <>
      <div className="key-intro plate-soft">
        <span className="key-intro-ico" aria-hidden="true">
          <IconKey />
        </span>
        <div className="grow">
          <div className="key-intro-title">API key 只能访问「{space.name}」这个空间</div>
          <div className="key-intro-text">
            把 key 交给 Agent，它就能在这个空间里建页面、取批阅结果。key 只在创建时显示一次，库里只存哈希。怀疑泄露就立即吊销，不影响其他空间。
          </div>
        </div>
        <button type="button" className="btn primary" onClick={() => setCreating(true)}>
          <IconPlus /> 新建 API key
        </button>
      </div>
      {table}
      <p className="pane-foot">
        key 的权限是读写：建页面、发布新版本、查状态、取批阅结果、归档页面；不能登录网页、提交批阅或管理 key。每个空间最多 20 个有效 key。
      </p>

      {creating ? (
        <NewKeyDialog
          spaceId={space.id}
          onCreated={() => {
            keys.reload();
            onChanged();
          }}
          onClose={() => setCreating(false)}
        />
      ) : null}
      {revoking ? (
        <ConfirmDialog
          title="吊销 API key"
          confirmText="吊销"
          danger
          onClose={() => setRevoking(null)}
          onConfirm={async () => {
            await api('POST', `/api/web/keys/${encodeURIComponent(revoking.id)}/revoke`);
            toast(`已吊销「${revoking.name}」`);
            keys.reload();
            onChanged();
          }}
        >
          吊销「{revoking.name}」（{revoking.prefix}…）后立即生效，用它的 Agent 会收到 401，不能恢复。需要的话再新建一个。
        </ConfirmDialog>
      ) : null}
    </>
  );
}

/** 新建 key：先填名称，创建后只显示一次完整 key 和「交给 Agent 的说明」，点「我已保存」才关。 */
function NewKeyDialog({ spaceId, onCreated, onClose }: { spaceId: string; onCreated: () => void; onClose: () => void }) {
  const { publicUrl } = useSession();
  const toast = useToast();
  const formId = useId();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreateApiKeyResponse | null>(null);
  // 显示 key 之后 Esc 和点遮罩都不关，避免没保存就丢了
  const close = useGuardedClose(onClose, busy || created !== null);
  const input = useRef<HTMLInputElement>(null);
  useInitialFocus(input);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const n = name.trim();
    if (!n) {
      setError('请填写名称');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await api<CreateApiKeyResponse>('POST', `/api/web/spaces/${encodeURIComponent(spaceId)}/keys`, { name: n });
      setCreated(res);
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (created) {
    return (
      <Modal
        title="key 已创建"
        onClose={close}
        width={560}
        footer={
          <>
            <button type="button" className="btn" onClick={() => copyWithToast(agentInstructions(publicUrl, created.secret), toast, '已复制说明')}>
              <IconCopy /> 复制说明
            </button>
            <button type="button" className="btn primary" onClick={onClose}>
              我已保存
            </button>
          </>
        }
      >
        <KeyCreated secret={created.secret} publicUrl={publicUrl} />
      </Modal>
    );
  }

  return (
    <Modal
      title="新建 API key"
      onClose={close}
      width={460}
      footer={<FormFooter formId={formId} busy={busy} onCancel={close} label="创建" busyLabel="创建中…" />}
    >
      <form id={formId} onSubmit={(e) => void submit(e)}>
        <label className="field">
          <span>名称（写清楚给谁用）</span>
          <input
            ref={input}
            className="input"
            value={name}
            maxLength={60}
            placeholder="例如：laptop-agent"
            autoComplete="off"
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {error ? <p className="form-error">{error}</p> : null}
      </form>
    </Modal>
  );
}
