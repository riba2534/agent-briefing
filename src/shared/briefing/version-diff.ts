/**
 * 新版本和紧挨着的上一版比改了什么（轻量：按章节、选择题和页头字段，不做逐字对比）。
 * 服务端在页面详情里算好（PageDetailResponse.versionDiff），前端只负责标记和写总括。
 */

/** 一个章节的变化。title 为 null 是第一个二级标题之前的开头部分。 */
export interface SectionDiff {
  title: string | null;
  /** 同名章节在所在版本里是第几个（从 0 开始），用来和目录、正文里的标题对上。删掉的章节按上一版算。 */
  occurrence: number;
  change: 'changed' | 'added' | 'removed';
}

/**
 * 选择题的变化，说法和「沿用上一版答案」一致：
 * added 新增；question 题目改了（题干变了）；options 选项变了（增删选项、选项文字变了）；recommended 推荐变了。
 * added 单独出现；其余几种可以同时出现。
 */
export type DecisionChange = 'added' | 'question' | 'options' | 'recommended';

export interface DecisionDiff {
  id: string;
  changes: DecisionChange[];
}

/** 页头字段（不在正文里、不太显眼的地方）：标题、摘要、阶段、推荐、页面类型、汇报的结果和相关链接。 */
export type HeaderField = 'title' | 'summary' | 'stage' | 'recommendation' | 'type' | 'outcome' | 'links';

export interface VersionDiff {
  /** 和第几版比（正在看的版本减 1）。 */
  base: number;
  /**
   * 有变化的章节：改过的、新加的按这一版里的顺序，删掉的排在最后（按上一版的顺序）。没变的不列。
   * 比较章节正文时不含选择题块（选择题单独比，见 decisions），空白差别忽略。
   */
  sections: SectionDiff[];
  /** 有变化的选择题，按这一版里的顺序。没变的不列。 */
  decisions: DecisionDiff[];
  /** 上一版有、这一版没有的选择题（按上一版的顺序）。 */
  removedDecisions: { id: string; question: string }[];
  /** 变了的页头字段。 */
  header: HeaderField[];
}
