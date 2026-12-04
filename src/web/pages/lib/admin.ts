/** 管理后台（/admin）用到的纯函数。归 F2。 */
import type { InviteDTO } from '../../../shared/web-api';

/** 邀请码的状态文字和颜色（chip 的类名）。 */
export function inviteStatus(invite: InviteDTO, now: Date = new Date()): { label: string; tone: 'pending' | 'reviewed' | 'archived' } {
  switch (invite.status) {
    case 'exhausted':
      return { label: '已用完', tone: 'reviewed' };
    case 'revoked':
      return { label: '已吊销', tone: 'archived' };
    case 'expired':
      return { label: '已过期', tone: 'archived' };
    default: {
      if (invite.expiresAt === null) return { label: '有效 · 长期', tone: 'pending' };
      const ms = new Date(invite.expiresAt).getTime() - now.getTime();
      if (!Number.isFinite(ms)) return { label: '有效', tone: 'pending' };
      if (ms <= 0) return { label: '已过期', tone: 'archived' };
      const hours = Math.ceil(ms / 3600_000);
      const left = hours < 24 ? `${hours} 小时后过期` : `${Math.ceil(hours / 24)} 天后过期`;
      return { label: `有效 · ${left}`, tone: 'pending' };
    }
  }
}
