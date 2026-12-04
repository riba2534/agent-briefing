import type { ReactNode } from 'react';
import { copyWithToast } from '../ui/clipboard';
import { useToast } from '../ui/toast';
import { agentInstructions } from '../pages/lib/agent-instructions';
import { IconCopy } from './icons';

export interface KeyCreatedProps {
  secret: string;
  publicUrl: string;
}

/** 只显示一次的提示条（琥珀色记号块）：key、邀请链接共用。 */
export function OnceBanner({ children }: { children: ReactNode }) {
  return (
    <div className="banner warn flat once-banner">
      <span className="ico" aria-hidden="true">
        !
      </span>
      <div className="grow">{children}</div>
    </div>
  );
}

/** 一段需要复制的原文：fill 底的等宽凹槽 + 复制按钮。 */
export function Groove({ text, copyLabel, toastText, testId }: { text: string; copyLabel: string; toastText: string; testId?: string }) {
  const toast = useToast();
  return (
    <div className="groove">
      <span className="groove-text" data-testid={testId}>
        {text}
      </span>
      <button type="button" className="btn sm groove-copy" aria-label={copyLabel} onClick={() => copyWithToast(text, toast, toastText)}>
        <IconCopy />
        复制
      </button>
    </div>
  );
}

/** 新建 key 后只显示一次的内容：完整 key 和「交给 Agent 的说明」。 */
export function KeyCreated({ secret, publicUrl }: KeyCreatedProps) {
  const text = agentInstructions(publicUrl, secret);
  return (
    <div className="key-created">
      <OnceBanner>
        <b>这个 key 只显示这一次。</b>
        <div className="sub">关掉这个窗口后，谁都看不到完整的 key，丢了只能吊销后重建。</div>
      </OnceBanner>
      <div className="groove-label">API key</div>
      <Groove text={secret} copyLabel="复制 key" toastText="已复制 key" testId="secret" />
      <div className="groove-label">交给 Agent 的说明（复制后发给它）</div>
      <pre className="groove snippet">{text}</pre>
    </div>
  );
}
