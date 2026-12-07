import type { Decision, TocEntry } from '../../shared/briefing/types';
import type { VersionDiff } from '../../shared/briefing/version-diff';
import { IconSparkle } from '../components/icons';
import { headingAnchorId } from './markdown';
import { diffSummary } from './version-diff';

export interface VersionNoteProps {
  /** 服务端算好的和上一版比改了什么；第 1 版为 null，旧服务端不返回（undefined）。 */
  diff: VersionDiff | null | undefined;
  /** Agent 在 front matter 里写的 changes（这一版改了什么）。 */
  changes: string | null | undefined;
  toc: readonly TocEntry[];
  decisions: readonly Decision[];
  /** 点总括里的章节名：跳到那一节的标题。 */
  onJumpSection: (blockId: string) => void;
}

/**
 * 概要卡最上面的「这一版改了什么」：Agent 自己写的 changes 在前、字大一些，自动标出的改动（总括）跟在后面。
 * 都没有时不显示（第 1 版没写 changes、旧服务端只有 changes 时只显示 changes）。
 */
export function VersionNote({ diff, changes, toc, decisions, onJumpSection }: VersionNoteProps) {
  const parts = diff ? diffSummary(diff, toc, decisions) : null;
  if (!changes && !parts) return null;
  return (
    <div className="ov-sec vd-note">
      <div className="ov-label">这一版改了什么</div>
      {changes ? (
        // Agent 自己说的，和网站比对出来的总括分开：照「Agent 推荐」的样子标出来源
        <div className="rec-line vd-said">
          <IconSparkle className="rec-ico" />
          <div className="rec-body">
            <div className="rec-label">Agent 说</div>
            <p className="vd-changes">{changes}</p>
          </div>
        </div>
      ) : null}
      {parts ? (
        <p className={`vd-auto${changes ? '' : ' solo'}`}>
          {parts.map((p, i) =>
            typeof p === 'string' ? (
              p
            ) : (
              <a
                key={i}
                className="vd-sec"
                href={`#${headingAnchorId(p.blockId)}`}
                onClick={(e) => {
                  e.preventDefault();
                  onJumpSection(p.blockId);
                }}
              >
                {p.text}
              </a>
            ),
          )}
        </p>
      ) : null}
    </div>
  );
}
