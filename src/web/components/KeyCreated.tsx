import { copyText } from '../ui/clipboard';
import { useToast } from '../ui/toast';
import { agentInstructions } from '../pages/lib/agent-instructions';

export interface KeyCreatedProps {
  secret: string;
  publicUrl: string;
}

/** 新建 key 后只显示一次的内容：完整 key 和「交给 Agent 的说明」。 */
export function KeyCreated({ secret, publicUrl }: KeyCreatedProps) {
  const toast = useToast();
  const text = agentInstructions(publicUrl, secret);
  return (
    <div className="key-created">
      <div className="warnline">这个 key 只显示这一次。关掉这个窗口后，谁都看不到完整的 key，丢了只能吊销后重建。</div>
      <div className="secret">
        <span className="grow" data-testid="secret">
          {secret}
        </span>
        <button
          type="button"
          className="btn sm"
          onClick={() => void copyText(secret).then((ok) => toast(ok ? '已复制 key' : '复制失败，请手动选中复制'))}
        >
          复制
        </button>
      </div>
      <div className="snippet-title">交给 Agent 的说明（复制后发给它）</div>
      <pre className="snippet">{text}</pre>
    </div>
  );
}

export function copyInstructions(publicUrl: string, secret: string, toast: (m: string) => void): void {
  void copyText(agentInstructions(publicUrl, secret)).then((ok) => toast(ok ? '已复制说明' : '复制失败，请手动选中复制'));
}
