/**
 * 起步模板：能直接用的一版，把项目列出来，点项目名打开它的详情。
 * 只用沙箱里有的东西：dashboard.onData 给数据，data-open-project 负责跳转，颜色和字号用网站注入的设计变量。
 * 文字一律用 textContent 放进去，快照里的内容不会被当成 HTML。
 */
import type { DashboardTemplateSource } from '../../../shared/dashboard/web';

export const STARTER_TEMPLATE: DashboardTemplateSource = {
  html: `<main id="projects">
  <p class="quiet">正在等数据…</p>
</main>
`,
  css: `#projects {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 300px), 1fr));
  gap: var(--s-4);
  padding: var(--s-1);
}
.project {
  padding: var(--s-4) var(--s-4) var(--s-3);
  border-radius: var(--r-md);
  background: var(--paper);
  box-shadow: var(--shadow-paper);
}
.name {
  padding: 0;
  border: 0;
  background: none;
  color: var(--ink);
  font: inherit;
  font-size: var(--fs-md);
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.name:hover { color: var(--accent-ink); }
.stage { margin-left: var(--s-2); color: var(--ink-3); font-size: var(--fs-sm); }
.project p { margin: var(--s-2) 0 0; color: var(--ink-2); }
.project .next { color: var(--ink); }
.quiet { color: var(--ink-3); font-size: var(--fs-sm); }
`,
  js: `const root = document.getElementById('projects');

function add(parent, tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  parent.append(node);
  return node;
}

// 第一次有数据、之后每次数据变化都会调用
dashboard.onData((data) => {
  root.replaceChildren();
  if (data.projects.length === 0) add(root, 'p', 'quiet', '还没有项目。');
  for (const p of data.projects) {
    const card = add(root, 'section', 'project', '');
    const name = add(card, 'button', 'name', p.name);
    name.setAttribute('data-open-project', p.id);
    if (p.stage) add(card, 'span', 'stage', p.stage);
    if (p.summary) add(card, 'p', 'summary', p.summary);
    if (p.next) add(card, 'p', 'next', '下一步：' + p.next);
  }
});
`,
};
