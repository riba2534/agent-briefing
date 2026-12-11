/**
 * 触屏上写批注的入口（纯函数，方便测试）。
 *
 * 用手指选中文字时，iOS 的系统菜单、安卓的浮动工具栏和选择柄都在选区附近，浮在选区旁边的按钮会和它们互相遮挡、抢点击。
 * 所以触屏上不在选区旁放按钮，而是等选区稳定后，在屏幕下方拇指够得到的位置出现一个操作条：「批注选中的文字」；
 * 系统菜单照常保留。不选字也能写：点一下正文里的某一段，这一段淡淡标出，操作条变成「给这一段写批注」。
 * 用鼠标时保持原来的做法（选区旁的「批注」浮钮、悬停段落出现的整段按钮）。是手指还是鼠标按最近一次指针操作判断。
 */

/** 选区不再变化这么久之后才算选好：拖动选择柄时 selectionchange 会连续触发，抬手后系统菜单也要一点时间出现。 */
export const TOUCH_SELECTION_SETTLE_MS = 350;

/** 点到这些元素上不算「点段落」：链接、按钮、输入框、选项、题目卡片、代码块的展开按钮，它们有自己的用途。 */
export const TAP_IGNORE_SELECTOR = 'a, button, input, textarea, select, label, summary, [role="button"], .dec, .dec-mini, .code-toggle';

export type TouchActionKind = 'text' | 'block';

export const TOUCH_ACTION_LABEL: Record<TouchActionKind, string> = {
  text: '批注选中的文字',
  block: '给这一段写批注',
};

/** 点按事件的目标（DOM 元素里用到的部分）。 */
export interface TapTarget {
  closest(selector: string): TapTarget | null;
  getAttribute(name: string): string | null;
}

/** 这次点按落在哪个能写整段批注的块上；点在链接、按钮等控件上，或者不在能批注的块里时为 null。 */
export function tappedBlock(target: TapTarget | null, annotatable: (blockId: string) => boolean): string | null {
  if (!target || target.closest(TAP_IGNORE_SELECTOR)) return null;
  const id = target.closest('[data-block]')?.getAttribute('data-block') ?? null;
  return id !== null && annotatable(id) ? id : null;
}

/** 点选的段落：再点同一段取消，点别的段换过去，点到段落以外取消。 */
export function nextPicked(current: string | null, tapped: string | null): string | null {
  return tapped === null || tapped === current ? null : tapped;
}

/**
 * 底部操作条显示哪一种：只在触屏、能作答、没有正在写的批注时显示；选中的文字优先，其次是点选的段落。
 */
export function touchActionKind(state: {
  touch: boolean;
  editable: boolean;
  writing: boolean;
  textSelected: boolean;
  picked: string | null;
}): TouchActionKind | null {
  if (!state.touch || !state.editable || state.writing) return null;
  if (state.textSelected) return 'text';
  return state.picked !== null ? 'block' : null;
}

/**
 * 触屏上写批注时「正在批注的文字」的高亮（输入框聚焦后系统选区会消失）：面板开着、页面还能作答、
 * 是选中文字打开的（有 range）才标；面板关掉或页面变成只读（例如别处提交了）时清掉。
 */
export function pendingHighlight<R>(pop: { range?: R } | null, editable: boolean): R[] {
  return editable && pop?.range ? [pop.range] : [];
}
