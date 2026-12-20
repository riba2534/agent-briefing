/**
 * 事项的项目信息（front matter 的 project）和方案的审批信息（front matter 的 approval）在 Agent API 里的样子（snake_case）。
 * 两者都只是展示副本：网站不执行任何动作，项目的阶段、授权和执行以 Agent 本地的策略为准。
 */
import type { ApprovalInfo, ProjectInfo } from '../../shared/briefing/types';

export interface AgentProject {
  phase: string | null;
  env: string[];
  automation: ProjectInfo['automation'];
  allowed: string[];
  manual: string[];
  scope: string | null;
  policy_rev: string | null;
}

export interface AgentApproval {
  action: ApprovalInfo['action'];
  target: string | null;
  executor: ApprovalInfo['executor'];
  risk: ApprovalInfo['risk'];
  hard_boundary: boolean;
}

export function agentProject(p: ProjectInfo | null): AgentProject | null {
  if (!p) return null;
  return { phase: p.phase, env: p.env, automation: p.automation, allowed: p.allowed, manual: p.manual, scope: p.scope, policy_rev: p.policyRev };
}

export function agentApproval(a: ApprovalInfo | null): AgentApproval | null {
  if (!a) return null;
  return { action: a.action, target: a.target, executor: a.executor, risk: a.risk, hard_boundary: a.hardBoundary };
}
