/**
 * 概览：十秒内看懂现在怎样。从上到下是「几件等你定、几件在做、几件受阻」一句话、受阻的是哪个项目和等你定的事 ›
 * 每个项目现在怎样、下一步、谁在做什么、卡在哪（没动作的压成一行）› 独立事项 › 最近的变化（宽屏在右边一栏，从最上面开始）。
 * 事情再多，首屏也要看得到项目和进展：等你定的多了压成一行一件，单栏时项目压成两行一个，都是点一下展开；
 * 收起、只列前几条由 dashboard.css 按屏幕宽度决定，这里只标出哪些可以收。
 * 说法都来自快照，不算百分比；等你定的事只给去原页面的链接，这里没有批准按钮。
 */
import { IconDashboard } from '../components/icons';
import { EmptyState } from '../components/EmptyState';
import { useDashboard } from './context';
import { Changes } from './overview/Changes';
import { Lead } from './overview/Lead';
import { Projects } from './overview/Projects';
import '../styles/board.css';
import '../styles/dashboard.css';

export function Overview() {
  const { state } = useDashboard();
  if (state.revision === 0) {
    return (
      <EmptyState compact icon={<IconDashboard />} title="还没有快照">
        Agent 发来第一份快照后，项目、任务和等你定的事会出现在这里。
      </EmptyState>
    );
  }
  return (
    <div className="db-overview">
      <Lead />
      <Projects />
      <Changes />
    </div>
  );
}
