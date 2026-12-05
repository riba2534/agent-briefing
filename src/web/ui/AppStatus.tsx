import { UpdatePrompt } from '../pwa/UpdatePrompt';
import { NetworkStatus } from './NetworkStatus';
import '../styles/status.css';

/** 全站共用的状态提示位：顶栏下方居中，离线提示和「有新版本」提示从上往下排。 */
export function AppStatus() {
  return (
    <div className="app-status">
      <NetworkStatus />
      <UpdatePrompt />
    </div>
  );
}
