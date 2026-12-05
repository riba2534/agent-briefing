import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  INSTALL_HINT_KEY,
  InstallCardView,
  InstallHintView,
  InstallMenuItem,
  dismissHint,
  installState,
  isAppleMobile,
  isHintDismissed,
  isSafari,
  shouldShowHint,
  type InstallState,
} from './install';
import { listenForInstall, promptInstall, resetInstallForTest } from './install-prompt';

const UA = {
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1',
  // iPadOS 的 Safari 默认请求桌面版网站，UA 和 Mac 上的 Safari 一样
  desktopSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.7339.122 Mobile/15E148 Safari/604.1',
  iphoneEdge:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/140.0.3485.94 Mobile/15E148 Safari/605.1.15',
  iphoneWechat:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.50(0x1800323c) NetType/WIFI Language/zh_CN',
  androidChrome: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
  windowsChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36',
};

const device = (userAgent: string, maxTouchPoints = 0) => ({ userAgent, maxTouchPoints });
const browser = { standalone: false, installed: false, canPrompt: false };

describe('isAppleMobile', () => {
  it('iPhone、iPad 的 UA 直接认出来', () => {
    expect(isAppleMobile(device(UA.iphoneSafari, 5))).toBe(true);
    expect(isAppleMobile(device(UA.iphoneChrome, 5))).toBe(true);
  });
  it('桌面版 UA：有多点触摸的是 iPad，没有的是 Mac', () => {
    expect(isAppleMobile(device(UA.desktopSafari, 5))).toBe(true);
    expect(isAppleMobile(device(UA.desktopSafari, 0))).toBe(false);
  });
  it('安卓、Windows 不算', () => {
    expect(isAppleMobile(device(UA.androidChrome, 5))).toBe(false);
    expect(isAppleMobile(device(UA.windowsChrome, 10))).toBe(false);
  });
});

describe('isSafari', () => {
  it('Safari 本身', () => {
    expect(isSafari(UA.iphoneSafari)).toBe(true);
    expect(isSafari(UA.desktopSafari)).toBe(true);
  });
  it('套着 WebKit 的其他浏览器和 App 内置浏览器不算', () => {
    expect(isSafari(UA.iphoneChrome)).toBe(false);
    expect(isSafari(UA.iphoneEdge)).toBe(false);
    expect(isSafari(UA.iphoneWechat)).toBe(false);
    expect(isSafari(UA.androidChrome)).toBe(false);
    expect(isSafari(UA.windowsChrome)).toBe(false);
  });
});

describe('installState', () => {
  it('在独立窗口里优先于一切', () => {
    expect(installState({ ...browser, standalone: true, canPrompt: true, device: device(UA.windowsChrome) })).toBe('standalone');
    expect(installState({ ...browser, standalone: true, device: device(UA.iphoneSafari, 5) })).toBe('standalone');
  });
  it('刚装好、能一键安装', () => {
    expect(installState({ ...browser, installed: true, device: device(UA.windowsChrome) })).toBe('installed');
    expect(installState({ ...browser, canPrompt: true, device: device(UA.androidChrome, 5) })).toBe('prompt');
  });
  it('iPhone、iPad：Safari 给步骤，其他浏览器另说', () => {
    expect(installState({ ...browser, device: device(UA.iphoneSafari, 5) })).toBe('ios-safari');
    expect(installState({ ...browser, device: device(UA.desktopSafari, 5) })).toBe('ios-safari');
    expect(installState({ ...browser, device: device(UA.iphoneChrome, 5) })).toBe('ios-other');
    expect(installState({ ...browser, device: device(UA.iphoneWechat, 5) })).toBe('ios-other');
  });
  it('其他情况只能给一般说法', () => {
    expect(installState({ ...browser, device: device(UA.desktopSafari, 0) })).toBe('manual');
    expect(installState({ ...browser, device: device(UA.androidChrome, 5) })).toBe('manual');
  });
});

describe('shouldShowHint', () => {
  it('触屏上、iOS Safari 或能一键安装、没关掉时显示', () => {
    expect(shouldShowHint('ios-safari', true, false)).toBe(true);
    expect(shouldShowHint('prompt', true, false)).toBe(true);
  });
  it('鼠标操作、关掉过、或其他状态都不显示', () => {
    expect(shouldShowHint('ios-safari', false, false)).toBe(false);
    expect(shouldShowHint('prompt', true, true)).toBe(false);
    for (const s of ['standalone', 'installed', 'ios-other', 'manual'] as InstallState[]) expect(shouldShowHint(s, true, false)).toBe(false);
  });
});

describe('引导卡关掉后记在这台设备上', () => {
  const memory = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  };
  it('键名用设备前缀（退出登录时不清）', () => {
    expect(INSTALL_HINT_KEY.startsWith('agent-briefing-device:')).toBe(true);
  });
  it('关掉之后读得到', () => {
    const s = memory();
    expect(isHintDismissed(s)).toBe(false);
    dismissHint(s);
    expect(isHintDismissed(s)).toBe(true);
    expect(s.m.get(INSTALL_HINT_KEY)).toBe('1');
  });
  it('存储不可用时不报错', () => {
    const broken = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(isHintDismissed(broken)).toBe(false);
    expect(() => dismissHint(broken)).not.toThrow();
    expect(isHintDismissed(null)).toBe(false);
  });
});

/** 造一个 beforeinstallprompt 事件。 */
function installEvent(outcome: 'accepted' | 'dismissed') {
  const prompt = vi.fn(async () => {});
  const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt, userChoice: Promise.resolve({ outcome }) });
  return { e, prompt };
}

const menu = () => renderToStaticMarkup(<InstallMenuItem onDone={() => {}} />);

describe('安装事件与头像菜单里的「安装应用」', () => {
  beforeEach(() => resetInstallForTest());

  it('没收到安装事件时菜单里没有这一项', () => {
    expect(menu()).toBe('');
  });

  it('收到 beforeinstallprompt：拦下浏览器的默认提示，菜单里出现「安装应用」', () => {
    const t = new EventTarget();
    listenForInstall(t);
    const { e } = installEvent('accepted');
    t.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(menu()).toContain('安装应用');
    expect(menu()).toContain('role="menuitem"');
  });

  it('一个事件只能用一次：用过之后入口消失，再调用返回 unavailable', async () => {
    const t = new EventTarget();
    listenForInstall(t);
    const { e, prompt } = installEvent('dismissed');
    t.dispatchEvent(e);
    await expect(promptInstall()).resolves.toBe('dismissed');
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(menu()).toBe('');
    await expect(promptInstall()).resolves.toBe('unavailable');
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('prompt() 抛错时当作不能安装', async () => {
    const t = new EventTarget();
    listenForInstall(t);
    const e = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: async () => {
        throw new Error('NotAllowedError');
      },
      userChoice: Promise.resolve({ outcome: 'accepted' }),
    });
    t.dispatchEvent(e);
    await expect(promptInstall()).resolves.toBe('unavailable');
  });

  it('appinstalled 之后不再提供安装', () => {
    const t = new EventTarget();
    listenForInstall(t);
    t.dispatchEvent(installEvent('accepted').e);
    t.dispatchEvent(new Event('appinstalled'));
    expect(menu()).toBe('');
  });
});

describe('空间列表页的引导卡', () => {
  it('iOS Safari：步骤默认收起，卡片只有一句话和「怎么添加」', () => {
    const html = renderToStaticMarkup(<InstallHintView state="ios-safari" onInstall={() => {}} onDismiss={() => {}} />);
    expect(html).toContain('添加到主屏幕');
    expect(html).not.toContain('install-steps');
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>怎么添加<\/button>/);
    expect(html).toContain('aria-label="关掉安装提示"');
  });
  it('iOS Safari：展开后是三步，按 Apple 支持页的说法', () => {
    const html = renderToStaticMarkup(<InstallHintView state="ios-safari" onInstall={() => {}} onDismiss={() => {}} defaultOpen />);
    expect(html).toMatch(/<button[^>]*aria-expanded="true"[^>]*aria-controls="([^"]+)"[^>]*>收起步骤<\/button>/);
    const controls = html.match(/aria-controls="([^"]+)"/)![1];
    expect(html).toContain(`<ol class="install-steps" id="${controls}">`);
    expect(html).toContain('「页面菜单」');
    expect(html).toContain('「共享」');
    expect(html).toContain('「编辑操作」');
    expect(html).toContain('「作为网页 App 打开」');
    expect(html).toContain('「添加」');
    expect(html).not.toContain('>安装<');
    expect(html).toContain('aria-label="关掉安装提示"');
  });
  it('能一键安装：给「安装」按钮', () => {
    const html = renderToStaticMarkup(<InstallHintView state="prompt" onInstall={() => {}} onDismiss={() => {}} />);
    expect(html).toContain('安装到这台设备');
    expect(html).toMatch(/<button[^>]*class="btn primary sm"[^>]*>.*安装<\/button>/);
    expect(html).not.toContain('install-steps');
    expect(html).toContain('aria-label="关掉安装提示"');
  });
});

describe('用户设置页的「装到手机或平板」', () => {
  const card = (state: InstallState) => renderToStaticMarkup(<InstallCardView state={state} host="briefing.example.com" onInstall={() => {}} />);
  it('每种状态都说清楚', () => {
    expect(card('standalone')).toContain('现在就是在装好的应用里');
    expect(card('installed')).toContain('已经装到这台设备');
    expect(card('prompt')).toContain('可以一键安装');
    expect(card('prompt')).toMatch(/<button[^>]*>.*安装<\/button>/);
    expect(card('ios-safari')).toContain('install-steps');
    expect(card('ios-other')).toContain('用 Safari 打开 <b class="install-host">briefing.example.com</b>');
    expect(card('manual')).toContain('briefing.example.com');
    expect(card('manual')).toContain('安卓');
  });
  it('只有能一键安装时才有按钮', () => {
    for (const s of ['standalone', 'installed', 'ios-safari', 'ios-other', 'manual'] as InstallState[]) expect(card(s)).not.toContain('<button');
  });
  it('都有同一个标题', () => {
    for (const s of ['standalone', 'installed', 'prompt', 'ios-safari', 'ios-other', 'manual'] as InstallState[]) {
      expect(card(s)).toContain('<h3>装到手机或平板</h3>');
    }
  });
});
