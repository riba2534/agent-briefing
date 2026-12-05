import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({ online: true }));
vi.mock('./network', async (orig) => ({ ...(await orig<typeof import('./network')>()), useOnline: () => net.online }));

const { NetworkStatus, networkNotice } = await import('./NetworkStatus');
const { maskClosesOnPress, Modal, modalStyle } = await import('./Modal');

afterEach(() => {
  net.online = true;
});

describe('networkNotice', () => {
  it('离线时一直提示，刚恢复时短暂提示，平时不提示', () => {
    expect(networkNotice(false, false)).toMatchObject({ kind: 'offline', title: '没有联网', text: '联网后自动恢复' });
    expect(networkNotice(false, true)?.kind).toBe('offline');
    expect(networkNotice(true, true)).toMatchObject({ kind: 'back', title: '已重新联网' });
    expect(networkNotice(true, false)).toBeNull();
  });
});

describe('NetworkStatus', () => {
  it('离线时渲染一条读屏能读到的提示', () => {
    net.online = false;
    const html = renderToStaticMarkup(<NetworkStatus />);
    expect(html).toContain('class="net-status is-offline"');
    expect(html).toContain('role="status"');
    expect(html).toContain('没有联网');
    expect(html).toContain('联网后自动恢复');
  });

  it('在线时什么都不渲染（状态提示位保持空）', () => {
    expect(renderToStaticMarkup(<NetworkStatus />)).toBe('');
  });
});

describe('Modal', () => {
  it('宽度写进 --modal-w，手机上由样式改成底部面板', () => {
    expect(modalStyle(440)).toEqual({ '--modal-w': '440px' });
    const html = renderToStaticMarkup(
      <Modal title="新建目录" onClose={() => {}} width={460} footer={<button type="button">创建</button>}>
        <p>正文</p>
      </Modal>,
    );
    expect(html).toContain('style="--modal-w:460px"');
    expect(html).not.toContain('width:460px');
    expect(html).toContain('class="modal-body"');
    expect(html).toContain('class="modal-foot"');
  });

  it('点遮罩：鼠标按下就关，手指等 click 再关', () => {
    expect(maskClosesOnPress('mouse')).toBe(true);
    expect(maskClosesOnPress('touch')).toBe(false);
    expect(maskClosesOnPress('pen')).toBe(false);
  });
});
