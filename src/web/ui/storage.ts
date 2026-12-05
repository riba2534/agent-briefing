/** 浏览器的 localStorage（默认）或 sessionStorage；没有 window、或存储被禁用（隐私模式等）时返回 null。 */
export function browserStorage(kind: 'localStorage' | 'sessionStorage' = 'localStorage'): Storage | null {
  try {
    return typeof window !== 'undefined' ? (window[kind] ?? null) : null;
  } catch {
    return null;
  }
}
