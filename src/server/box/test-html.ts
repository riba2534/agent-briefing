/**
 * 测试用：按 HTML 标准的规则切出文档里的 <script> 和 <style>，用来证明内容没有逃出自己那一段。
 * 只做这两种元素的边界：<style> 到第一个「</style」为止；<script> 里遇到「<!--」之后又遇到「<script」时，
 * 下一个「</script」只是退出这一层、不结束元素（标准里的 script data double escaped 状态）。
 */
export interface RawElement {
  tag: 'script' | 'style';
  text: string;
  /** 这个元素结束之后的全部内容；没有结束标签时是空串。 */
  after: string;
}

export function rawElements(html: string): RawElement[] {
  const out: RawElement[] = [];
  let rest = html;
  for (;;) {
    const m = /<!--|<(script|style)(?=[\s/>])[^>]*>/i.exec(rest);
    if (!m) return out;
    rest = rest.slice(m.index + m[0].length);
    if (!m[1]) {
      const end = rest.indexOf('-->');
      if (end < 0) return out;
      rest = rest.slice(end + 3);
      continue;
    }
    const tag = m[1].toLowerCase() as RawElement['tag'];
    const end = tag === 'style' ? (/<\/style(?=[\s/>])[^>]*>/i.exec(rest) ?? null) : scriptEnd(rest);
    out.push({ tag, text: end ? rest.slice(0, end.index) : rest, after: end ? rest.slice(end.index + end[0].length) : '' });
    if (!end) return out;
    rest = rest.slice(end.index + end[0].length);
  }
}

function scriptEnd(s: string): RegExpExecArray | null {
  const token = /<!--|-->|<script(?=[\s/>])|<\/script(?=[\s/>])[^>]*>/gi;
  let state: 'plain' | 'escaped' | 'double' = 'plain';
  for (let m = token.exec(s); m; m = token.exec(s)) {
    const t = m[0].toLowerCase();
    if (t === '<!--') state = state === 'plain' ? 'escaped' : state;
    else if (t === '-->') state = 'plain';
    else if (t === '<script') state = state === 'escaped' ? 'double' : state;
    else if (state === 'double') state = 'escaped';
    else return m;
  }
  return null;
}
