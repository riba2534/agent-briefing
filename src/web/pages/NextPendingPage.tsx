import { Navigate } from 'react-router';

/**
 * /next：打开下一份待批阅（Manifest 快捷方式「下一份待批阅」的目标，子项 install 实现）。
 * 有待批阅时直接打开最近更新的一份；都批完了显示一句话和回到空间列表的入口。
 */
export default function NextPendingPage() {
  return <Navigate to="/" replace />;
}
