import React from 'react';
import { BrandTile } from '../BrandMark.jsx';
import { ZwIcon } from '../Icons.jsx';

/**
 * 极简克制空状态（Claude / Codex 范式）：
 * - 无营销感大卡片、无染色底、无上浮位移、无重阴影；
 * - 严格保留「今天想创作什么？」文案与 4 个 inspire-* data-testid。
 */
function DirectorHero({
  isEn,
  t,
  resumeSession,
  onInspireVideoAd,
  onOpenDesignStudio,
  onOpenWorkflowTab,
  onSelectSession,
}) {
  return (
    <div className="zw-hero zw-hero-clean">
      <BrandTile size={36} />
      <h1>{isEn ? 'What would you like to create today?' : '今天想创作什么？'}</h1>
      <p className="zw-hero-lead">
        {isEn
          ? 'Describe the video, design, or workflow you want to build.'
          : '描述你想创作的视频、设计或工作流，其余交给我。'}
      </p>

      <div className="zw-inspire-row" data-testid="hero-inspire-row">
        <button
          type="button"
          className="zw-inspire-pill"
          data-testid="inspire-video-ad"
          onClick={() => onInspireVideoAd?.()}
        >
          <ZwIcon name="video" size={14} />
          <span>{isEn ? 'Shoot a 30s product ad film' : '拍一支 30 秒新品广告片'}</span>
        </button>
        <button
          type="button"
          className="zw-inspire-pill"
          data-testid="inspire-design-web"
          onClick={() => onOpenDesignStudio?.(
            isEn
              ? 'Design a high-craft brand official website with clean typography, hero showcase, feature sections, and clear CTA.'
              : '设计一个高级感品牌官网：包含品牌主视觉 Hero、核心卖点模块、视觉画廊与转化行动按钮，保持克制留白与高级排版。',
          )}
        >
          <ZwIcon name="palette" size={14} />
          <span>{isEn ? 'Design a luxury brand website' : '设计一个高级感品牌官网'}</span>
        </button>
        <button
          type="button"
          className="zw-inspire-pill"
          data-testid="inspire-workflow-loop"
          onClick={() => onOpenWorkflowTab?.('enterprise-data-video-loop')}
        >
          <ZwIcon name="workflow" size={14} />
          <span>{isEn ? 'Run enterprise data-to-video loop' : '跑一套企业数据投放闭环'}</span>
        </button>
        <button
          type="button"
          className="zw-inspire-pill"
          data-testid="inspire-social-pack"
          onClick={() => onOpenDesignStudio?.(
            isEn
              ? 'Design a cohesive Xiaohongshu multi-slide visual matrix (cover + feature breakdown + comparison + CTA card) with clean typography and consistent brand palette.'
              : '设计一套小红书多图视觉矩阵：包含吸睛封面、核心卖点拆解卡、前后对比卡与转化引导尾卡，保持统一品牌配色与杂志级排版。',
          )}
        >
          <ZwIcon name="layout-grid" size={14} />
          <span>{isEn ? 'Design a social visual matrix' : '设计一套小红书多图视觉矩阵'}</span>
        </button>
      </div>

      {resumeSession && (
        <div className="zw-resume">
          <ZwIcon name="history" size={13} />
          <span>{t('chat.resumeLast')}</span>
          <button type="button" onClick={() => onSelectSession?.(resumeSession.id)}>
            {resumeSession.title || t('chat.recentChatFallback')}
          </button>
        </div>
      )}
    </div>
  );
}

export default React.memo(DirectorHero);
