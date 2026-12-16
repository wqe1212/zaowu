'use strict';
/**
 * 模板目录分组：把 9 套内置模板中的 1 套商业团队主推模板置顶，
 * 其余 8 套折叠进「更多行业模板」，不改动任何 workflows/*.sop.json 原文。
 */

const FEATURED_TEMPLATE_ID = 'product-launch-ad-loop';
const FEATURED_TEMPLATE_FILE = 'product-launch-ad-loop.sop.json';
const FEATURED_BADGE = '推荐：团队标准生产线（免配置体验）';
const FEATURED_BADGE_EN = 'Recommended: Team Standard Line (no setup needed)';
const FEATURED_SUBTITLE = '品牌 / 电商 6 镜宣发合规成片线：并行画面与配音分支 + 人工审校签字闸门';
const FEATURED_SUBTITLE_EN = 'Brand / e-commerce 6-shot launch line with parallel visual & voice branches and human review gates';
const MORE_TEMPLATES_LABEL = '更多行业模板';
const MORE_TEMPLATES_LABEL_EN = 'More industry templates';

function isFeaturedTemplate(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.fileName === FEATURED_TEMPLATE_FILE) return true;
  if (item.sop?.meta?.id === FEATURED_TEMPLATE_ID) return true;
  const filePath = String(item.filePath || '');
  return filePath.toLowerCase().endsWith(FEATURED_TEMPLATE_FILE.toLowerCase());
}

/**
 * 把工作流列表拆成「置顶主推模板」与「其余模板」。
 * 找不到主推模板时 featured 为 null（旧测试夹具或用户删掉模板时不影响其余列表）。
 */
function partitionTemplateItems(items) {
  const list = Array.isArray(items) ? items.filter(Boolean) : [];
  const featured = list.find((item) => isFeaturedTemplate(item)) || null;
  const others = list.filter((item) => item !== featured);
  return {
    featured,
    others,
    total: list.length,
    moreCount: others.length,
  };
}

module.exports = {
  FEATURED_TEMPLATE_ID,
  FEATURED_TEMPLATE_FILE,
  FEATURED_BADGE,
  FEATURED_BADGE_EN,
  FEATURED_SUBTITLE,
  FEATURED_SUBTITLE_EN,
  MORE_TEMPLATES_LABEL,
  MORE_TEMPLATES_LABEL_EN,
  isFeaturedTemplate,
  partitionTemplateItems,
};
