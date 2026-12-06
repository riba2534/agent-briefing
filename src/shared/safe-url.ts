/**
 * http(s) 地址能不能放心显示成链接：只认 http 和 https，要有主机，不能带用户名或密码
 * （https://paypal.com@evil.example 这种写法会把真实主机藏起来）。正文链接（src/web/review/links.ts）和汇报的相关链接共用。
 */
export function isSafeWebUrl(url: URL): boolean {
  return (url.protocol === 'http:' || url.protocol === 'https:') && !!url.host && !url.username && !url.password;
}
