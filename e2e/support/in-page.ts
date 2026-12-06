/**
 * 注入到页面里的工具（page.addInitScript）。函数会被序列化后在浏览器里执行，只能用函数体里的东西，不能引用外部变量。
 *
 * - installFakeViewport：替换 window.visualViewport，模拟软键盘弹出（可视视口变矮）、键盘打开时滚动（offsetTop 变化）、
 *   工具栏伸缩和双指放大。iOS 弹出键盘时只缩小可视视口、布局视口不变，桌面浏览器里只能这样模拟。
 * - installProbe：window.__ab，量「固定或悬浮的元素」挡住了哪里。不按类名点名：凡是 position 为 fixed 或 sticky、
 *   画在屏幕上的元素都算（顶栏、提交栏、轻提示、选字入口、写批注的底部面板……），新加的悬浮元素自动算进来。
 */

export interface Box {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface Floating extends Box {
  name: string;
}

export interface Cover {
  /** 合计挡住的高度（顶部和底部的并集），px。 */
  px: number;
  /** 占视口高度的比例，0–1。 */
  ratio: number;
  top: number;
  bottom: number;
  items: string[];
}

export interface Probe {
  visible(el: Element | null): boolean;
  rect(el: Element): Box;
  floating(): Floating[];
  /** 正文这一列（.doc-body 的横向范围）被悬浮元素挡住的高度。 */
  cover(): Cover;
  /** 顶部悬浮元素的下沿（没挡住时为 0）。 */
  bandTop(r?: Box): number;
  /** 底部悬浮元素的上沿（没挡住时为视口高度）。 */
  bandBottom(r?: Box): number;
  overlaps(r: Box): string[];
  /** 元素完整露在顶部、底部悬浮元素之间，没有和任何悬浮元素重叠。 */
  clear(el: Element): boolean;
  /** 能不能把 el 滚到悬浮元素之外完整露出：先试顶部贴顶栏，再试底部贴提交栏上沿。 */
  reveal(el: Element): Promise<{ ok: boolean; over?: string[]; h?: number }>;
  /** 元素中心点这一下点到的是不是它自己（没被别的东西盖住）。 */
  hits(el: Element): { ok: boolean; at?: string };
  /** 元素整个在视口里，中心和四角（往里收几像素）点到的都是它自己：按实际叠放次序判断有没有被盖住。 */
  unobscured(el: Element): boolean;
  frame(): Promise<void>;
  /**
   * 等页面停止滚动（平滑滚动结束）。传了 from（动作之前的 scrollY）时，先等滚动开始（最多 1.5 秒）再等它停下：
   * 机器忙时程序滚动可能晚几百毫秒才开始，只看「停没停」会在开始之前就结束。
   */
  settle(from?: number): Promise<void>;
  /** 一张题目卡片的位置。 */
  card(id: string): CardState;
  bar(): BarState;
}

export interface CardState {
  ok: boolean;
  fits: boolean;
  cardH: number;
  band: number;
  top: number;
  bottom: number;
  bandTop: number;
  limit: number;
  over: string[];
  coveredOpts: number;
  opts: number;
}

export interface BarState {
  visible: boolean;
  top: number;
  bottom: number;
  height: number;
  dockPos: string;
  kb: string | null;
  vvTop: number;
  vvBottom: number;
  innerHeight: number;
}

declare global {
  interface Window {
    __ab: Probe;
    __vv(patch: { kb?: number; offsetTop?: number; scale?: number }): void;
    __vvReset(): void;
  }
}

export function installFakeViewport(): void {
  const real = window.visualViewport;
  if (!real) return;
  const ctl = { on: false, kb: 0, offsetTop: 0, scale: 1 };
  const et = new EventTarget();
  const fake = {
    get width() {
      return ctl.on ? innerWidth / ctl.scale : real.width;
    },
    get height() {
      return ctl.on ? (innerHeight - ctl.kb) / ctl.scale : real.height;
    },
    get offsetTop() {
      return ctl.on ? ctl.offsetTop : real.offsetTop;
    },
    get offsetLeft() {
      return ctl.on ? 0 : real.offsetLeft;
    },
    get pageTop() {
      return scrollY + this.offsetTop;
    },
    get pageLeft() {
      return scrollX + this.offsetLeft;
    },
    get scale() {
      return ctl.on ? ctl.scale : real.scale;
    },
    addEventListener(t: string, f: EventListener, o?: AddEventListenerOptions) {
      et.addEventListener(t, f, o);
      real.addEventListener(t, f, o);
    },
    removeEventListener(t: string, f: EventListener, o?: EventListenerOptions) {
      et.removeEventListener(t, f, o);
      real.removeEventListener(t, f, o);
    },
    dispatchEvent(e: Event) {
      return et.dispatchEvent(e);
    },
  };
  Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => fake });
  window.__vv = (patch) => {
    Object.assign(ctl, { on: true }, patch);
    et.dispatchEvent(new Event('resize'));
    et.dispatchEvent(new Event('scroll'));
  };
  window.__vvReset = () => {
    Object.assign(ctl, { on: false, kb: 0, offsetTop: 0, scale: 1 });
    et.dispatchEvent(new Event('resize'));
  };
}

export function installProbe(): void {
  const rect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width };
  };
  const shown = (el: Element) => {
    if (el.getClientRects().length === 0) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && Number(cs.opacity) > 0.05;
  };
  const visible = (el: Element | null): boolean => {
    if (!el || !shown(el)) return false;
    if (getComputedStyle(el).visibility === 'hidden') return false;
    for (let p = el.parentElement; p; p = p.parentElement) if (Number(getComputedStyle(p).opacity) <= 0.05) return false;
    return true;
  };
  const transparent = (c: string) => c === 'transparent' || /rgba\(.*,\s*0\)$/.test(c) || /\/\s*0\)$/.test(c);
  /** 元素自己有没有画出东西（背景、阴影、边框、文字、图片、控件）。 */
  const paints = (el: Element) => {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden') return false;
    if (!transparent(cs.backgroundColor) || cs.backgroundImage !== 'none' || cs.boxShadow !== 'none') return true;
    if (cs.backdropFilter && cs.backdropFilter !== 'none') return true;
    if (['IMG', 'SVG', 'svg', 'INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'CANVAS'].includes(el.tagName)) return true;
    if (['Top', 'Bottom', 'Left', 'Right'].some((s) => Number.parseFloat(cs.getPropertyValue(`border-${s.toLowerCase()}-width`)) > 0 && !transparent(cs.getPropertyValue(`border-${s.toLowerCase()}-color`)))) return true;
    return [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim() !== '');
  };
  /** 悬浮元素里真正画出来的部分：自己画了就是自己的框，没画（透明的包装层）就往里找。 */
  const painted = (el: Element, out: Box[]) => {
    if (!shown(el)) return;
    if (paints(el)) {
      const r = rect(el);
      if (r.width > 0 && r.height > 0) out.push(r);
      return;
    }
    for (const c of el.children) painted(c, out);
  };
  const nameOf = (el: Element) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return cls ? `${el.tagName.toLowerCase()}.${cls}` : el.tagName.toLowerCase();
  };
  const sample = (r: Box) => `${Math.round(r.top)}–${Math.round(r.bottom)}`;

  // 哪些元素是 fixed、sticky：遍历全页要几毫秒，DOM 或 class、style 变了才重新找
  let roots: Element[] | null = null;
  let observing = false;
  const floatingRoots = () => {
    if (!observing) {
      new MutationObserver(() => (roots = null)).observe(document.documentElement, {
        subtree: true,
        childList: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'open', 'data-zoom', 'data-kb', 'data-input'],
      });
      window.addEventListener('resize', () => (roots = null));
      observing = true;
    }
    if (roots) return roots;
    const doc = document.querySelector('.doc-body');
    const found: Element[] = [];
    for (const el of document.body.querySelectorAll('*')) {
      const pos = getComputedStyle(el).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      if (doc && el.contains(doc)) continue;
      if (found.some((r) => r.contains(el))) continue;
      found.push(el);
    }
    roots = found;
    return found;
  };

  const probe: Probe = {
    visible,
    rect,
    floating() {
      const out: Floating[] = [];
      for (const root of floatingRoots()) {
        if (!shown(root)) continue;
        const boxes: Box[] = [];
        painted(root, boxes);
        for (const b of boxes) {
          if (b.bottom <= 0 || b.top >= innerHeight || b.right <= 0 || b.left >= innerWidth) continue;
          out.push({ name: nameOf(root), ...b });
        }
      }
      return out;
    },
    cover() {
      const doc = document.querySelector('.doc-body');
      const col = doc ? rect(doc) : { left: 0, right: innerWidth };
      const fl = this.floating().filter((f) => f.right > col.left + 1 && f.left < col.right - 1);
      const spans = fl.map((f) => [Math.max(0, f.top), Math.min(innerHeight, f.bottom)] as const).filter(([a, b]) => b > a).sort((a, b) => a[0] - b[0]);
      let px = 0;
      let end = -Infinity;
      for (const [a, b] of spans) {
        if (b <= end) continue;
        px += b - Math.max(a, end);
        end = b;
      }
      const top = Math.max(0, ...fl.filter((f) => f.top < innerHeight / 2).map((f) => Math.min(innerHeight, f.bottom)));
      const bottom = innerHeight - Math.min(innerHeight, ...fl.filter((f) => f.top >= innerHeight / 2).map((f) => Math.max(0, f.top)));
      return { px: Math.round(px), ratio: px / innerHeight, top: Math.round(top), bottom: Math.round(bottom), items: [...new Set(fl.map((f) => `${f.name} ${sample(f)}`))] };
    },
    bandTop(r) {
      const fl = this.floating().filter((f) => f.top < innerHeight / 2 && (!r || (f.right > r.left && f.left < r.right)));
      return Math.max(0, ...fl.map((f) => f.bottom));
    },
    bandBottom(r) {
      const fl = this.floating().filter((f) => f.top >= innerHeight / 2 && (!r || (f.right > r.left && f.left < r.right)));
      return Math.min(innerHeight, ...fl.map((f) => f.top));
    },
    overlaps(r) {
      return this.floating()
        .filter((f) => r.top < f.bottom - 0.5 && f.top < r.bottom - 0.5 && r.left < f.right - 0.5 && f.left < r.right - 0.5)
        .map((f) => f.name);
    },
    clear(el) {
      const r = rect(el);
      return r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && this.overlaps(r).length === 0;
    },
    async reveal(el) {
      const check = () => {
        const r = rect(el);
        const over = this.overlaps(r);
        return { ok: r.top >= -0.5 && r.bottom <= innerHeight + 0.5 && over.length === 0, r, over };
      };
      const r0 = rect(el);
      window.scrollTo({ top: scrollY + r0.top - (this.bandTop(r0) + 8), behavior: 'instant' });
      await this.frame();
      const c = check();
      if (c.ok) return { ok: true };
      window.scrollTo({ top: scrollY + c.r.bottom - (this.bandBottom(c.r) - 8), behavior: 'instant' });
      await this.frame();
      const c2 = check();
      if (c2.ok) return { ok: true };
      return { ok: false, over: c2.over.length ? c2.over : c.over, h: Math.round(c2.r.height) };
    },
    hits(el) {
      const r = rect(el);
      const x = r.left + r.width / 2;
      const y = r.top + r.height / 2;
      const hit = document.elementFromPoint(x, y);
      const label = el instanceof HTMLInputElement ? el.closest('label') : null;
      const ok = !!hit && (el.contains(hit) || hit.contains(el) || (!!label && label.contains(hit)));
      return ok ? { ok } : { ok, at: hit ? nameOf(hit) : '（视口外）' };
    },
    unobscured(el) {
      const target = el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox') ? (el.closest('label') ?? el) : el;
      const r = rect(target);
      if (r.width < 1 || r.height < 1 || r.top < -0.5 || r.left < -0.5 || r.bottom > innerHeight + 0.5 || r.right > innerWidth + 0.5) return false;
      const d = Math.min(6, r.width / 4, r.height / 4);
      const pts = [
        [r.left + r.width / 2, r.top + r.height / 2],
        [r.left + d, r.top + d],
        [r.right - d, r.top + d],
        [r.left + d, r.bottom - d],
        [r.right - d, r.bottom - d],
      ];
      return pts.every(([x, y]) => {
        const hit = document.elementFromPoint(x!, y!);
        return !!hit && (target.contains(hit) || hit.contains(target));
      });
    },
    async frame() {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    },
    async settle(from) {
      if (from !== undefined) for (let i = 0; i < 30 && Math.abs(scrollY - from) < 0.5; i++) await new Promise((r) => setTimeout(r, 50));
      let last = -1;
      let same = 0;
      for (let i = 0; i < 80 && same < 6; i++) {
        await new Promise((r) => setTimeout(r, 50));
        if (Math.abs(scrollY - last) < 0.5) same++;
        else same = 0;
        last = scrollY;
      }
    },
    card(id) {
      const card = document.getElementById(`dec-${id}`)!;
      const r = rect(card);
      const top = this.bandTop(r);
      const limit = this.bandBottom(r);
      const band = limit - top;
      const fits = r.height <= band;
      const over = this.overlaps(r);
      const opts = [...card.querySelectorAll('.opt')];
      const coveredOpts = opts.filter((o) => {
        const ro = rect(o);
        return ro.top < top || ro.bottom > innerHeight || this.overlaps(ro).length > 0;
      }).length;
      // 放得下：整张卡片在顶栏和提交栏之间；放不下：顶端对齐顶栏（留 24px 以内的空）
      const ok = fits ? r.top >= top - 0.5 && r.bottom <= limit + 0.5 : r.top >= top - 0.5 && r.top <= top + 24;
      return { ok, fits, cardH: Math.round(r.height), band: Math.round(band), top: Math.round(r.top), bottom: Math.round(r.bottom), bandTop: Math.round(top), limit: Math.round(limit), over, coveredOpts, opts: opts.length };
    },
    bar() {
      const bar = document.querySelector('.dock .submit-bar')!;
      const dock = document.querySelector('.dock')!;
      const vv = window.visualViewport;
      const r = bar.getBoundingClientRect();
      return {
        visible: visible(bar),
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        height: Math.round(r.height),
        dockPos: getComputedStyle(dock).position,
        kb: document.documentElement.getAttribute('data-kb'),
        vvTop: vv ? Math.round(vv.offsetTop) : 0,
        vvBottom: vv ? Math.round(vv.offsetTop + vv.height) : innerHeight,
        innerHeight,
      };
    },
  };
  Object.defineProperty(window, '__ab', { value: probe, configurable: true });
}
