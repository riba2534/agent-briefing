import { useId, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, errorMessage } from '../api';
import { Modal } from '../ui/Modal';
import { useToast } from '../ui/toast';
import type { SpaceDTO } from '../../shared/web-api';
import { AppShell } from '../components/AppShell';
import { useApiGet, usePageTitle } from '../components/hooks';
import { useGuardedClose, useInitialFocus } from '../components/dialogs';
import { IconPlus } from '../components/icons';
import { SPACE_DESC_MAX, SPACE_NAME_MAX, spaceHref } from './lib/space-view';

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
      footer={
        <>
          <button type="button" className="btn ghost" onClick={close} disabled={busy}>
            取消
          </button>
          <button type="submit" form={formId} className="btn primary" disabled={busy}>
            {busy ? '创建中…' : '创建'}
          </button>
        </>
      }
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

export function SpaceCard({ space }: { space: SpaceDTO }) {
  const c = space.counts;
  return (
    <Link to={spaceHref(space.id, { kind: 'all' })} className="card space-card">
      <div className="space-card-top">
        <h3>{space.name}</h3>
        {c.pending > 0 ? <span className="chip pending">待批阅 {c.pending}</span> : <span className="chip plain">无待办</span>}
      </div>
      {space.description ? <div className="muted space-desc">{space.description}</div> : <div className="faint space-desc">没有说明</div>}
      <div className="stats">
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
    </Link>
  );
}

/** 空间列表（/）。 */
export default function SpacesPage() {
  usePageTitle('我的项目空间');
  const navigate = useNavigate();
  const toast = useToast();
  const spaces = useApiGet<{ items: SpaceDTO[] }>('/api/web/spaces');
  const [creating, setCreating] = useState(false);

  const onCreated = (space: SpaceDTO) => {
    setCreating(false);
    toast(`已创建空间「${space.name}」`);
    navigate(spaceHref(space.id, { kind: 'all' }));
  };

  let body;
  if (spaces.data) {
    const items = spaces.data.items;
    body =
      items.length === 0 ? (
        <div className="card empty-state">
          <h2>还没有项目空间</h2>
          <p className="muted">空间是放页面的地方。用起来分三步：</p>
          <ol className="steps">
            <li>新建一个空间，比如「个人基础设施」。</li>
            <li>在空间设置里新建 API key，把弹窗里「交给 Agent 的说明」发给你的 Agent。</li>
            <li>Agent 把需要你拍板的方案发成页面，你在这里批阅。</li>
          </ol>
          <button type="button" className="btn primary" onClick={() => setCreating(true)}>
            <IconPlus /> 新建空间
          </button>
        </div>
      ) : (
        <div className="grid-spaces">
          {items.map((s) => (
            <SpaceCard key={s.id} space={s} />
          ))}
          <button type="button" className="card space-card new" onClick={() => setCreating(true)}>
            <IconPlus /> 新建空间
          </button>
        </div>
      );
  } else if (spaces.error) {
    body = (
      <div className="card empty-state">
        <p className="error-text">{errorMessage(spaces.error)}</p>
        <button type="button" className="btn" onClick={spaces.reload}>
          重试
        </button>
      </div>
    );
  } else {
    body = <div className="loading-line">加载中…</div>;
  }

  return (
    <AppShell>
      <div className="page-pad">
        <h1>我的项目空间</h1>
        <p className="muted page-lead">每个空间有自己的目录、页面和 API key，空间之间互不可见。</p>
        {body}
      </div>
      {creating ? <NewSpaceDialog onClose={() => setCreating(false)} onCreated={onCreated} /> : null}
    </AppShell>
  );
}
