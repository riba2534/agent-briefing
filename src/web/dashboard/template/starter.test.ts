/** 起步模板真的跑一遍：给它一个最小的 dashboard 和 document，看画出来的是什么。 */
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { FULL_SNAPSHOT } from '../../../shared/dashboard/fixture';
import type { DashboardData } from '../../../shared/dashboard/types';
import { normalizeSnapshot } from '../../../shared/dashboard/validate';
import { STARTER_TEMPLATE } from './starter';

class Node {
  className = '';
  textContent = '';
  children: Node[] = [];
  attrs: Record<string, string> = {};
  constructor(readonly tag: string) {}
  append(n: Node) {
    this.children.push(n);
  }
  replaceChildren() {
    this.children = [];
  }
  setAttribute(k: string, v: string) {
    this.attrs[k] = v;
  }
}

function run() {
  const root = new Node('main');
  let draw: ((d: DashboardData) => void) | undefined;
  vm.runInNewContext(STARTER_TEMPLATE.js, {
    document: { getElementById: (id: string) => (STARTER_TEMPLATE.html.includes(`id="${id}"`) ? root : null), createElement: (t: string) => new Node(t) },
    dashboard: { onData: (fn: typeof draw) => (draw = fn) },
  });
  return { root, draw: draw! };
}

describe('起步模板', () => {
  it('列出项目：名字、阶段、现在怎样、下一步，点名字打开项目；数据变了重画，不越积越多', () => {
    const { root, draw } = run();
    const data = normalizeSnapshot(FULL_SNAPSHOT);
    draw(data);
    draw(data);
    expect(root.children).toHaveLength(3);
    const [name, ...rest] = root.children[0]!.children;
    expect(name).toMatchObject({ tag: 'button', textContent: '家庭照片归档', attrs: { 'data-open-project': 'photo-archive' } });
    expect(rest.map((n) => n.textContent)).toEqual(['迁移', data.projects[0]!.summary, `下一步：${data.projects[0]!.next}`]);
    draw({ ...data, projects: [] });
    expect(root.children.map((n) => n.textContent)).toEqual(['还没有项目。']);
  });

  it('快照文字只当文字放：不用 innerHTML，也不碰沙箱里没有的东西', () => {
    expect(STARTER_TEMPLATE.js).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write|fetch|localStorage|cookie/);
    expect(STARTER_TEMPLATE.css).not.toMatch(/#[0-9a-f]{3,8}\b|url\(|@import/i);
  });
});
