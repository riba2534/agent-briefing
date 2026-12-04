/** 服务端所有错误响应的格式（Agent API 和网页接口共用），见方案 §3.4。 */
export interface ApiErrorItem {
  code: string;
  message: string;
  /** Markdown 源文件里的行号（从 1 开始）。 */
  line?: number;
  field?: string;
  /** 怎么改对，最好附正确写法。 */
  hint?: string;
  /** 说明文档的小节链接。 */
  docs?: string;
}

export interface ApiErrorBody {
  error: ApiErrorItem;
  /** 全部错误；只有一个错误时也是长度为 1 的数组。 */
  errors: ApiErrorItem[];
  [extra: string]: unknown;
}
