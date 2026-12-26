/**
 * 管理自定义视图：各版列表、编辑新的一版、预览、启用和回退。
 * 一版存下来就不再改，改动都是另存一版；存了不会自动启用，换在用的版本要机主自己点。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  TEMPLATE_NOTE_MAX_CHARS,
  type CreateDashboardTemplateResponse,
  type DashboardTemplateDetailResponse,
  type DashboardTemplateDTO,
  type DashboardTemplatesResponse,
} from '../../../shared/dashboard/web';
import { api, errorMessage } from '../../api';
import { CancelButton } from '../../components/dialogs';
import { useApiGet } from '../../components/hooks';
import { IconPlus } from '../../components/icons';
import { EmptyState, LoadError, Loading } from '../../components/StateViews';
import { Modal } from '../../ui/Modal';
import { useToast } from '../../ui/toast';
import { useDashboard } from '../context';
import { dashboardApiPath } from '../data';
import { Time } from '../parts';
import {
  authorText,
  checkFailed,
  checkPassed,
  isDirty,
  savedText,
  sizeText,
  switchVersion,
  type CheckResult,
  type Draft,
} from './manager';
import { STARTER_TEMPLATE } from './starter';
import { SandboxFrame } from './TemplateFrame';
import '../../styles/dashboard-template.css';

export interface TemplateManagerProps {
  onClose: () => void;
  /** 换了发布的版本：页面重新取数。 */
  onChanged: () => void;
}

type View =
  | { kind: 'list' }
  /** from：以哪一版为底；起步模板为 null。 */
  | { kind: 'edit'; from: number | null; base: Draft }
  | { kind: 'preview'; version: number };

const WIDTH: Record<View['kind'], number> = { list: 720, edit: 1040, preview: 1240 };

export function TemplateManager({ onClose, onChanged }: TemplateManagerProps) {
  const { spaceId, slug } = useDashboard();
  const root = dashboardApiPath(spaceId, slug);
  const list = useApiGet<DashboardTemplatesResponse>(`${root}/templates`);
  const toast = useToast();
  const [view, setView] = useState<View>({ kind: 'list' });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [check, setCheck] = useState<CheckResult | null>(null);
  /** 弹窗顶上的一句话：换版本没换成、刚存了一版。 */
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'check' | 'save' | 'switch' | 'open' | null>(null);
  /** 有没保存的内容时要离开：先问一句，记下要去哪。 */
  const [leaving, setLeaving] = useState<'close' | 'list' | null>(null);

  const published = list.data?.published ?? null;
  const dirty = view.kind === 'edit' && draft !== null && isDirty(draft, view.base);

  const show = (next: View, text: string | null = null) => {
    setView(next);
    setNotice(text);
    setCheck(null);
    setLeaving(null);
    setDraft(next.kind === 'edit' ? next.base : null);
  };

  const leave = (to: 'close' | 'list') => {
    // 请求在途时不关（和别的弹窗一样）；已经在问了再按一次 Esc 就是接着写
    if (busy) return;
    if (leaving) setLeaving(null);
    else if (dirty) setLeaving(to);
    else if (to === 'close') onClose();
    else show({ kind: 'list' });
  };

  const switchTo = async (version: number | null) => {
    setBusy('switch');
    setNotice(null);
    const r = await switchVersion(
      {
        put: (body) => api('PUT', `${root}/template`, body),
        refresh: () => {
          list.reload();
          onChanged();
        },
      },
      version,
      published,
    );
    setBusy(null);
    if (r.done) toast(r.text);
    show({ kind: 'list' }, r.done ? null : r.text);
  };

  const editFrom = async (version: number) => {
    setBusy('open');
    setNotice(null);
    try {
      const { source } = await api<DashboardTemplateDetailResponse>('GET', `${root}/templates/${version}`);
      show({ kind: 'edit', from: version, base: { html: source.html, css: source.css, js: source.js, note: '' } });
    } catch (err) {
      setNotice(`没能打开第 ${version} 版：${errorMessage(err)}`);
    }
    setBusy(null);
  };

  const submit = async (dryRun: boolean) => {
    if (!draft) return;
    setBusy(dryRun ? 'check' : 'save');
    setCheck(null);
    try {
      const r = await api<CreateDashboardTemplateResponse>('POST', `${root}/templates${dryRun ? '?dry_run=true' : ''}`, draft);
      if (r.template) {
        const known = (list.data?.templates ?? []).map((t) => t.version);
        list.reload();
        show({ kind: 'preview', version: r.template.version }, savedText(r.template.version, known));
      }
      setCheck(checkPassed(r));
    } catch (err) {
      setCheck(checkFailed(err));
    }
    setBusy(null);
  };

  // 换了一屏：从头看起，焦点也跟过去（刚点的按钮已经不在了）
  const body = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    body.current?.closest('.modal')?.scrollTo(0, 0);
    body.current?.closest('.modal-body')?.scrollTo(0, 0);
    body.current?.focus({ preventScroll: true });
  }, [view]);

  let title = '自定义视图';
  let content: ReactNode;
  let footer: ReactNode;
  if (view.kind === 'edit' && draft) {
    title = view.from === null ? '新建一版' : `以第 ${view.from} 版为底新建`;
    content = (
      <TemplateEditor
        draft={draft}
        onChange={(patch) => {
          setDraft({ ...draft, ...patch });
          setCheck(null);
        }}
        disabled={busy !== null}
        check={check}
      />
    );
    footer = (
      <>
        <CancelButton onClick={() => leave('list')} disabled={busy !== null} />
        <button type="button" className="btn" onClick={() => void submit(true)} disabled={busy !== null}>
          {busy === 'check' ? '检查中…' : '检查'}
        </button>
        <button type="button" className="btn primary" onClick={() => void submit(false)} disabled={busy !== null}>
          {busy === 'save' ? '保存中…' : '保存'}
        </button>
      </>
    );
  } else if (view.kind === 'preview') {
    title = `预览第 ${view.version} 版`;
    content = (
      <>
        {check && check.kind !== 'clean' ? <CheckView result={check} /> : null}
        <TemplatePreview key={view.version} path={`${root}/templates/${view.version}`} />
      </>
    );
    footer = (
      <>
        <button type="button" className="btn fill" onClick={() => leave('list')} disabled={busy !== null}>
          返回列表
        </button>
        <button type="button" className="btn primary" onClick={() => void switchTo(view.version)} disabled={busy !== null || !list.data || view.version === published}>
          {view.version === published ? '正在用这一版' : busy === 'switch' ? '正在换…' : '用这一版'}
        </button>
      </>
    );
  } else {
    const starter = () => show({ kind: 'edit', from: null, base: { ...STARTER_TEMPLATE, note: '' } });
    content = (
      <>
        <p className="tplm-about">
          自定义视图用你或 Agent 写的 HTML 显示同一份数据，只换展示。它在隔离的窗口里运行，拿不到你的登录身份，也不能替你批阅；出错时自动退回默认视图。
        </p>
        {list.data ? (
          <VersionList
            list={list.data}
            busy={busy !== null}
            onUse={(v) => void switchTo(v)}
            onPreview={(version) => show({ kind: 'preview', version })}
            onCopy={(v) => void editFrom(v)}
            onStart={starter}
          />
        ) : list.error ? (
          <LoadError error={list.error} onRetry={list.reload} compact />
        ) : (
          <Loading />
        )}
      </>
    );
    footer = (
      <>
        <CancelButton label="关闭" onClick={() => leave('close')} disabled={busy !== null} />
        {list.data && list.data.templates.length > 0 ? (
          <button type="button" className="btn primary" onClick={starter} disabled={busy !== null}>
            <IconPlus />
            新建一版
          </button>
        ) : null}
      </>
    );
  }

  return (
    <Modal
      title={title}
      width={WIDTH[view.kind]}
      onClose={() => leave('close')}
      footer={leaving ? <LeaveConfirm onStay={() => setLeaving(null)} onDrop={() => (leaving === 'close' ? onClose() : show({ kind: 'list' }))} /> : footer}
    >
      <div className="tplm" ref={body} tabIndex={-1}>
        {notice ? (
          <p className="tplm-notice" role="status">
            {notice}
          </p>
        ) : null}
        {content}
      </div>
    </Modal>
  );
}

/** 写了一半要走：换掉底部按钮，问一句。 */
export function LeaveConfirm({ onStay, onDrop }: { onStay: () => void; onDrop: () => void }) {
  return (
    <>
      <span className="grow tplm-leave" role="alert">
        写的内容还没有保存，离开就没了。
      </span>
      <button type="button" className="btn danger" onClick={onDrop}>
        不要了
      </button>
      <button type="button" className="btn primary" onClick={onStay} autoFocus>
        接着写
      </button>
    </>
  );
}

export interface VersionListProps {
  list: DashboardTemplatesResponse;
  busy: boolean;
  /** 换在用的版本；null 是回到默认视图。 */
  onUse: (version: number | null) => void;
  onPreview: (version: number) => void;
  onCopy: (version: number) => void;
  onStart: () => void;
}

export function VersionList({ list, busy, onUse, onPreview, onCopy, onStart }: VersionListProps) {
  if (list.templates.length === 0) {
    return (
      <EmptyState
        compact
        title="还没有自定义视图"
        actions={
          <button type="button" className="btn primary" onClick={onStart} disabled={busy}>
            从起步模板开始
          </button>
        }
      >
        起步模板把项目列成卡片，存下来就能用，也可以照着改。
      </EmptyState>
    );
  }
  return (
    <>
      <p className="tplm-now">
        <span className="grow">{list.published === null ? '现在用的是默认视图' : `现在用的是第 ${list.published} 版`}</span>
        {list.published === null ? null : (
          <button type="button" className="btn sm" onClick={() => onUse(null)} disabled={busy}>
            回到默认视图
          </button>
        )}
      </p>
      <ul className="tplm-list">
        {list.templates.map((t) => (
          <VersionRow key={t.version} template={t} busy={busy} onUse={onUse} onPreview={onPreview} onCopy={onCopy} />
        ))}
      </ul>
    </>
  );
}

function VersionRow({ template: t, busy, onUse, onPreview, onCopy }: { template: DashboardTemplateDTO; busy: boolean } & Pick<VersionListProps, 'onUse' | 'onPreview' | 'onCopy'>) {
  return (
    <li className="tplm-row">
      <div className="tplm-info">
        <p className="tplm-name">
          <b>第 {t.version} 版</b>
          {t.published ? <span className="chip">在用</span> : null}
          {t.note ? <span className="tplm-note">{t.note}</span> : null}
        </p>
        <p className="tplm-meta">
          <span>{authorText(t.createdBy)}</span>
          <Time at={t.createdAt} />
          <span>{sizeText(t.bytes)}</span>
        </p>
      </div>
      <div className="tplm-acts">
        <button type="button" className="btn sm" onClick={() => onPreview(t.version)} disabled={busy} aria-label={`预览第 ${t.version} 版`}>
          预览
        </button>
        <button type="button" className="btn sm" onClick={() => onCopy(t.version)} disabled={busy} aria-label={`复制第 ${t.version} 版来改`}>
          复制来改
        </button>
        {t.published ? null : (
          <button type="button" className="btn sm" onClick={() => onUse(t.version)} disabled={busy} aria-label={`用第 ${t.version} 版`}>
            用这一版
          </button>
        )}
      </div>
    </li>
  );
}

const CODE_FIELDS = [
  { key: 'html', label: 'HTML', hint: '放进页面主体的内容' },
  { key: 'css', label: 'CSS', hint: '可以用网站的设计变量，例如 var(--ink)' },
  { key: 'js', label: 'JS', hint: '用 dashboard.onData((data, meta) => …) 拿数据；不能联网' },
] as const;

export function TemplateEditor({
  draft,
  onChange,
  disabled,
  check,
}: {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  disabled: boolean;
  check: CheckResult | null;
}) {
  const wrong = new Set(check?.kind === 'errors' ? check.lines.map((l) => l.field) : []);
  return (
    <div className="tplm-editor">
      {check ? <CheckView result={check} /> : null}
      <label className="field tplm-wide">
        <span>备注（选填）</span>
        <input
          className={`input${wrong.has('note') ? ' invalid' : ''}`}
          value={draft.note}
          maxLength={TEMPLATE_NOTE_MAX_CHARS}
          placeholder="这一版改了什么"
          disabled={disabled}
          onChange={(e) => onChange({ note: e.target.value })}
        />
      </label>
      {CODE_FIELDS.map((f) => (
        <label key={f.key} className={`field${f.key === 'js' ? ' tplm-wide' : ''}`}>
          <span>{f.label}</span>
          <textarea
            className={`input tplm-code${wrong.has(f.key) ? ' invalid' : ''}`}
            value={draft[f.key]}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            disabled={disabled}
            onChange={(e) => onChange({ [f.key]: e.target.value })}
          />
          <small className="hint">{f.hint}</small>
        </label>
      ))}
    </div>
  );
}

const CHECK_TITLE: Record<CheckResult['kind'], string> = {
  clean: '没有发现问题，可以保存。',
  warnings: '可以用，但下面这些在隔离的窗口里不起作用：',
  errors: '改好下面这些才能保存：',
  failed: '这次没有成功，写的内容还在：',
};

export function CheckView({ result }: { result: CheckResult }) {
  // 结果在最上面，按钮在最下面：出来时滚到看得见
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest' });
  }, [result]);
  return (
    <div ref={box} className={`tplm-check ${result.kind}`} role={result.kind === 'errors' || result.kind === 'failed' ? 'alert' : 'status'}>
      <p>{CHECK_TITLE[result.kind]}</p>
      {result.lines.length === 0 ? null : (
        <ul>
          {result.lines.map((l, i) => (
            <li key={i}>
              {l.where ? <b>{l.where}</b> : null}
              {l.text}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** 用现在的真实数据画这一版，不影响正在用的。再试一次是从取地址开始重来：手上的旧地址可能就是过期的那个。 */
function TemplatePreview({ path }: { path: string }) {
  const [attempt, setAttempt] = useState(0);
  return <PreviewOnce key={attempt} path={path} onRetry={() => setAttempt((n) => n + 1)} />;
}

function PreviewOnce({ path, onRetry }: { path: string; onRetry: () => void }) {
  const detail = useApiGet<DashboardTemplateDetailResponse>(path);
  const toast = useToast();
  const [failed, setFailed] = useState<string | null>(null);
  if (failed !== null) {
    return (
      <EmptyState
        compact
        className="is-error"
        title="这一版没有显示出来"
        actions={
          <button type="button" className="btn" onClick={onRetry}>
            再试一次
          </button>
        }
      >
        {failed}
      </EmptyState>
    );
  }
  if (!detail.data) return detail.error ? <LoadError error={detail.error} onRetry={detail.reload} compact /> : <Loading />;
  return (
    <div className="tplm-preview">
      <SandboxFrame template={detail.data.preview} onFailed={setFailed} onOpen={() => toast('预览里不跳转，启用之后点了才会打开')} />
    </div>
  );
}
