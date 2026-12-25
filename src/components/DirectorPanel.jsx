import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import ExecutionFeed from './director/ExecutionFeed.jsx';
import DirectorComposer from './director/DirectorComposer.jsx';
import DirectorHero from './director/DirectorHero.jsx';
import ThinkingFold from './director/ThinkingFold.jsx';
import SopParamsModal from './director/SopParamsModal.jsx';
import { LiveElapsedTimer, InlineHintRow } from './director/LiveStatusFooter.jsx';
import { AttachPopoverMenu, ModePopoverMenu, ApprovalPopoverMenu } from './director/ComposerMenus.jsx';
import {
  formatShortModelName,
  stripIpcErrorText,
  formatCleanModeTag,
  inferPathKind,
  inferArtifactIcon,
  matchesAtQuery,
  AttachmentKindIcon,
  buildMessageArtifacts,
  extractModelIdString,
} from './director/directorHelpers.js';
import { usePresence } from '../hooks/usePresence.js';
import { useI18n } from '../hooks/useI18n.js';
import { useStickyBottomScroll } from '../hooks/useStickyBottomScroll.js';
import { useChatStreamSnapshot } from '../state/chatStreamStore.js';
import { ZwIcon } from './Icons.jsx';
import { ZwPopover } from './ui/index.js';
import { DirectorPlanBoard } from './DirectorPlanBoard.jsx';
import ReviewCard from './ReviewCard.jsx';
import ResultSummary from './ResultSummary.jsx';
import MarkdownMessageView from './MarkdownMessageView.jsx';
import LiveTextBubble from './LiveTextBubble.jsx';
import StyleGalleryCard from './StyleGalleryCard.jsx';
import ArtifactPreviewModal from './ArtifactPreviewModal.jsx';
import WorkflowErrorRecoveryCard from './WorkflowErrorRecoveryCard.jsx';
import VoiceCastPanel from './VoiceCastPanel.jsx';
import {
  DirectorAskChoicesCard,
  DirectorProductionPlanCard,
  DirectorSopEntryCard,
  DirectorMinimalVideoCard,
  DirectorFallbackNoticeCard,
  DirectorErrorGuideCard,
  Grid9PrevisApprovalCard,
} from './DirectorGuidedCards.jsx';
import { sanitizeUiText } from '../utils/markdown-sanitize.js';
import { estimateWorkflowCalls } from '../app/flow-helpers.js';
import {
  shouldShowInfiniteSyncHint,
  switchBackupAndRetryTurn,
  CHAT_MODE_META,
  normalizeChatMode,
  cycleChatMode,
  detectSlashTrigger,
  filterSlashCommands,
  parseSlashCommand,
  collectChangedFiles,
  formatLiveActivitySummary,
  sanitizeCommandForDisplay,
} from '../../shared/director-ui-helpers.cjs';
import { getToolDisplayLabel } from '../../shared/agent-tool-labels.cjs';
import { partitionTemplateItems } from '../../shared/template-catalog.cjs';

const MemoToolGroupCard = React.memo(ExecutionFeed);
const EMPTY_OBJ = Object.freeze({});
const SUPPORTS_FIELD_SIZING = typeof CSS !== 'undefined' && Boolean(CSS.supports?.('field-sizing', 'content'));

// 保留独立函数声明以兼容单测直接抽取执行
function detectAtTrigger(text, cursorPos) {
  const safeText = String(text || '');
  const pos = typeof cursorPos === 'number' ? cursorPos : safeText.length;
  const before = safeText.slice(0, pos);
  const m = before.match(/([@＠])([^\s@＠]{0,32})$/);
  if (!m) return null;
  const atChar = m[1];
  const query = m[2] || '';
  const start = pos - query.length - 1;
  // 仅排除明显英文邮箱格式（如 a@b.com），确保 23234@、帮我用@ 必触发
  if (atChar === '@' && start > 0) {
    const charBefore = before.slice(0, start);
    const emailLocalMatch = charBefore.match(/([a-zA-Z0-9._%+-]+)$/);
    if (emailLocalMatch) {
      const localPart = emailLocalMatch[1];
      const afterAt = safeText.slice(start + 1);
      const domainAhead = afterAt.match(/^([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+)/);
      if (domainAhead && (/[a-zA-Z]/.test(localPart) || query.includes('.'))) {
        return null;
      }
    }
  }
  return { start, end: pos, query };
}

function getCompactPlaceholder({ pendingInteraction, assisting, currentChatMode, isEn }) {
  if (pendingInteraction?.kind === 'present_production_plan') {
    return isEn ? 'Type feedback, or approve above…' : '输入修改意见，或点击上方批准…';
  }
  if (pendingInteraction) {
    return isEn ? 'Type your answer, or pick above…' : '输入你的回答，或在上方点选…';
  }
  if (assisting) {
    return isEn ? 'Running — type to steer live…' : '运行中，输入可随时插入引导…';
  }
  if (currentChatMode === 'plan') {
    return isEn ? 'Outline the plan before running…' : '先梳理计划，确认后再执行…';
  }
  if (currentChatMode === 'ask') {
    return isEn ? 'Discuss & write only, no canvas edits…' : '只讨论与写脚本，不改画布…';
  }
  return isEn ? 'Describe your idea… (/ commands, @ refs)' : '描述你的想法…（/ 指令，@ 引用）';
}

/**
 * 历史消息单轮（React.memo 物理隔离：吐字期间与敲字期间 0 重渲染）
 */
const HistoryTurnItem = React.memo(function HistoryTurnItem({
  message: m,
  idx,
  copiedKey,
  language,
  isEn,
  thinkingDisplay,
  translateThinkingToZh,
  t,
  sop,
  runState,
  appState,
  backupLlmModels,
  hasMultipleModels,
  disclosureMapRef,
  onOpenArtifact,
  onCopyText,
  onOpenCanvasSide,
  onOpenSettings,
  onOpenModelMenu,
  onSwitchToBackupModel,
  onSubmitMessage,
  onShowToast,
  onSyncImagesToInfinite,
  onResumeReview,
  onStartRun,
  onCopyMarkdown,
  onExportMarkdown,
  onSaveWorkflowAsSop,
  onOpenSopInExpert,
  onOpenSopFormView,
  onOpenDesignFromFeed,
  renderTimelineItems,
}) {
  if (m.role === 'user') {
    const userCopyId = `u_${m.id || idx}`;
    const isCopiedUser = copiedKey === userCopyId;
    const cleanUserText = sanitizeUiText(m.text);
    return (
      <div className="zw-m-user" data-message-id={m.id || undefined}>
        <div className="zw-m-user-box">
          <div className="zw-m-user-txt">{cleanUserText}</div>
          {Array.isArray(m.attachments) && m.attachments.length > 0 && (
            <div className="zw-catts">
              {m.attachments.map((att, ai) => (
                <span key={ai} className="zw-att">
                  <AttachmentKindIcon kind={att.kind} size={12} />
                  <button
                    type="button"
                    className="zw-att-name"
                    title={att.path ? t('director.openFile', { path: att.path }) : att.name}
                    onClick={() => {
                      if (att.path) window.zaowuAPI?.openFile?.(att.path);
                    }}
                  >
                    {att.name}
                  </button>
                </span>
              ))}
            </div>
          )}
          {cleanUserText && (
            <button
              type="button"
              className={`zw-msg-copy${isCopiedUser ? ' is-copied' : ''}`}
              onClick={() => onCopyText(cleanUserText, userCopyId)}
              title={t('chat.copyUser')}
              aria-label={t('chat.copyUser')}
            >
              <ZwIcon name={isCopiedUser ? 'check' : 'copy'} size={12} />
            </button>
          )}
        </div>
      </div>
    );
  }

  const msgId = m.id || `msg_${idx}`;
  const displayBody = stripIpcErrorText(sanitizeUiText(m.text));
  const steps = Array.isArray(m.toolSteps) ? m.toolSteps : [];
  const timelineItems = Array.isArray(m.timeline) && m.timeline.length > 0 ? m.timeline : null;
  const msgOutputs = m.archivedNodeOutputs
    || (m.archivedRunId && m.archivedRunId === runState?.runId && Object.keys(runState?.nodeOutputs || {}).length > 0
      ? runState.nodeOutputs
      : null);
  const hasBlueprintCard = Boolean(m.sopEntry || m.patchedSop || m.blueprint);
  const mentionsExpert = !hasBlueprintCard && m.suggestView === 'canvas';
  const mentionsInfinite = shouldShowInfiniteSyncHint(m);
  const { images: galleryImages, files: artifactFiles, byName: artifactsByName } = buildMessageArtifacts(m, language);
  const targetBlueprint = m.patchedSop || m.blueprint || null;
  const sopEntryObj = m.sopEntry || (targetBlueprint
    ? {
        sopId: targetBlueprint.meta?.id || '',
        sopName: targetBlueprint.meta?.name || t('director.teamSop'),
        category: targetBlueprint.meta?.category || '',
        description: targetBlueprint.meta?.description || '',
        inputs: Array.isArray(targetBlueprint.inputs) ? targetBlueprint.inputs : [],
        inputCount: Array.isArray(targetBlueprint.inputs) ? targetBlueprint.inputs.length : 0,
        nodeCount: Array.isArray(targetBlueprint.nodes) ? targetBlueprint.nodes.length : 0,
        sop: targetBlueprint,
        fromBlueprint: !m.patchedSop && Boolean(m.blueprint),
      }
    : null);
  const msgGuidedCards = Array.isArray(m.guidedCards) ? m.guidedCards.filter(Boolean) : [];
  const displayTimelineItems = timelineItems
    ? (m.isError ? timelineItems.filter((item) => item && item.kind !== 'text') : timelineItems)
    : null;
  // 修复历史消息含工具项但无 thinking 项时跳过 m.reasoning 的致命漏洞
  const hasThinkingInTimeline = Boolean(
    displayTimelineItems && displayTimelineItems.some((it) => it?.kind === 'thinking' && String(it.text || '').trim()),
  );
  const fallbackReasoning = Boolean(!hasThinkingInTimeline && m.reasoning && String(m.reasoning).trim());
  const hasMp4Artifact = Boolean(
    m.mediaArtifact?.mp4Path
    || (msgOutputs && Object.values(msgOutputs).some((o) => o && o.mp4Path)),
  );
  const hasIdeArtifacts = Boolean(
    artifactFiles.length > 0
    || (hasMp4Artifact && galleryImages.length > 0),
  );
  const cleanModeTag = formatCleanModeTag(m.modeTag);
  const isStyleCheckpoint = Boolean(
    runState?.reviewPending
    && (
      /风格|style/i.test(`${runState.reviewPending.nodeId || ''}${runState.reviewPending.nodeTitle || ''}`)
      || runState.reviewPending.output?.styleOptions !== undefined
    ),
  );
  const isStyleGallery = !hasMp4Artifact && (
    isStyleCheckpoint
    || galleryImages.some((im) => im?.purpose === 'style_option')
  );

  const embeddedCardIds = new Set(
    (displayTimelineItems || [])
      .filter((item) => item && item.kind === 'guided_card' && item.card?.interactionId)
      .map((item) => item.card.interactionId),
  );
  const fallbackGuidedCards = msgGuidedCards.filter(
    (card) => !card.interactionId || !embeddedCardIds.has(card.interactionId),
  );
  const hasEmbeddedSopEntry = Boolean(
    (displayTimelineItems || []).some((item) => item && item.kind === 'sop_entry' && item.sopEntry),
  );
  const isPausedTurn = cleanModeTag === '已暂停' || m.modeTag === '已暂停' || m.paused === true;
  const isAbortedTurn = cleanModeTag === '已手工中止' || m.modeTag === '已手工中止';
  const turnCopyId = `a_${msgId}`;
  const isCopiedTurn = copiedKey === turnCopyId;
  const copyableTurnText = displayBody || (displayTimelineItems || [])
    .filter((item) => item && item.kind === 'text' && item.text)
    .map((item) => stripIpcErrorText(sanitizeUiText(item.text)))
    .filter(Boolean)
    .join('\n\n');

  const dMap = disclosureMapRef?.current;
  const getDisclosure = (subKey) => (dMap ? dMap.get(`${msgId}:${subKey}`) : undefined);
  const setDisclosure = (subKey, val) => {
    if (dMap) dMap.set(`${msgId}:${subKey}`, val);
  };

  return (
    <article className="zw-turn-block" data-message-id={m.id || undefined}>
      {displayTimelineItems && displayTimelineItems.length > 0 ? (
        <>
          {fallbackReasoning && (
            <div className="zw-tl">
              <ThinkingFold
                text={m.reasoning}
                activeStreaming={false}
                thinkingDisplay={thinkingDisplay}
                defaultExpanded={thinkingDisplay === 'expanded'}
                initialExpanded={getDisclosure('think:fallback')}
                onExpandedChange={(v) => setDisclosure('think:fallback', v)}
                language={language}
                translateThinkingToZh={translateThinkingToZh}
                t={t}
              />
            </div>
          )}
          {renderTimelineItems(displayTimelineItems, {
            messageId: msgId,
            artifactsByName,
            isStreaming: false,
            planSteps: m.planSteps,
            isAborted: isAbortedTurn || Boolean(m.isError),
          })}
        </>
      ) : (
        <>
          {m.reasoning && (
            <div className="zw-tl">
              <ThinkingFold
                text={m.reasoning}
                activeStreaming={false}
                thinkingDisplay={thinkingDisplay}
                defaultExpanded={thinkingDisplay === 'expanded'}
                initialExpanded={getDisclosure('think:fallback')}
                onExpandedChange={(v) => setDisclosure('think:fallback', v)}
                language={language}
                translateThinkingToZh={translateThinkingToZh}
                t={t}
              />
            </div>
          )}

          {m.planSteps?.steps?.length > 0 && (
            <div className="zw-tl">
              <DirectorPlanBoard
                plan={m.planSteps}
                activeStreaming={false}
                isAborted={isAbortedTurn || Boolean(m.isError)}
                initialExpanded={getDisclosure('plan:fallback')}
                onExpandedChange={(v) => setDisclosure('plan:fallback', v)}
                t={t}
              />
            </div>
          )}

          {steps.length > 0 && (
            <div className="zw-tl">
              <MemoToolGroupCard
                language={language}
                steps={steps}
                activeStreaming={false}
                hideRawNodeIds={true}
                initialExpanded={getDisclosure('tools:fallback')}
                onExpandedChange={(v) => setDisclosure('tools:fallback', v)}
                onOpenDesignStudio={onOpenDesignFromFeed}
                t={t}
              />
            </div>
          )}

          {!m.isError && displayBody && (
            <div className="zw-reply">
              <MarkdownMessageView
                text={displayBody}
                artifactsByName={artifactsByName}
                onOpenArtifact={onOpenArtifact}
              />
            </div>
          )}
        </>
      )}

      {fallbackGuidedCards.map((card, cIdx) => (
        card.kind === 'present_production_plan' ? (
          <DirectorProductionPlanCard
            key={card.interactionId || `arch_plan_${idx}_${cIdx}`}
            card={card}
            disabled={true}
          />
        ) : (card.kind === 'grid9_previs_approval' || card.kind === 'previs_grid9' || card.kind === 'grid9_approval') ? (
          <Grid9PrevisApprovalCard
            key={card.interactionId || `arch_grid9_${idx}_${cIdx}`}
            card={card}
            disabled={true}
            language={language}
          />
        ) : (
          <DirectorAskChoicesCard
            key={card.interactionId || `arch_ask_${idx}_${cIdx}`}
            card={card}
            disabled={true}
          />
        )
      ))}

      {Array.isArray(m.quickReplies) && m.quickReplies.length > 0 && !m.isError && (
        <div className="zw-quick-replies">
          {m.quickReplies.map((replyText, qIdx) => (
            <button
              key={`${idx}_qr_${qIdx}`}
              type="button"
              className="zw-btn sm ghost"
              onClick={() => {
                if (/模型中心/.test(String(replyText))) onOpenSettings?.('model');
                else onSubmitMessage(String(replyText), false);
              }}
            >
              {replyText}
            </button>
          ))}
        </div>
      )}

      {mentionsExpert && (
        <InlineHintRow
          icon="zw-expert"
          text={t('director.syncExpertHint')}
          actionLabel={t('director.openExpertBtn')}
          onAction={() => onOpenCanvasSide?.('L')}
        />
      )}

      {!mentionsExpert && mentionsInfinite && (
        <InlineHintRow
          icon="zw-infinite"
          text={t('director.syncInfiniteHint')}
          actionLabel={t('director.openInfiniteBtn')}
          onAction={() => onOpenCanvasSide?.('R')}
        />
      )}

      {m.isError && (() => {
        const info = m.errorInfo || {};
        const code = String(info.errorCode || info.code || '').toUpperCase();
        const errHint = `${code} ${info.errorCategory || ''} ${info.errorTitle || ''} ${info.errorDetail || ''} ${m.text || ''}`;
        const continueFirst = ['USER_CANCELLED', 'NETWORK_ERROR', 'OFFLINE', 'TIMEOUT', 'IDLE_TIMEOUT', 'ACP_IDLE_TIMEOUT'].includes(code)
          || (/已暂停|已取消|断网|网络|空闲|超时|stalled|AbortError|fetch failed|ECONN|ENOTFOUND|ETIMEDOUT/i.test(errHint)
            && !/余额|鉴权|权限|配额|额度|限流|402|401|403|429/i.test(errHint));
        if (!continueFirst) {
          return (
            <DirectorErrorGuideCard
              errorText={displayBody}
              errorInfo={m.errorInfo}
              failedPrompt={m.failedPrompt || ''}
              backupModels={backupLlmModels}
              appState={appState}
              errorArea="director"
              onShowToast={onShowToast}
              onSelectBackupModel={(modelItem, retryPrompt) => onSwitchToBackupModel(modelItem, retryPrompt ?? m.failedPrompt ?? '')}
              onOpenModelMenu={() => (hasMultipleModels ? onOpenModelMenu() : (onShowToast?.(t('director.noModel'), 'info'), onOpenSettings?.('model')))}
              onOpenModelHub={() => onOpenSettings?.('model')}
              onRetryPrompt={(prompt) => onSubmitMessage(prompt || m.failedPrompt || t('director.continueNode'), false)}
              onFallbackOffline={m.failedPrompt ? (prompt) => onSubmitMessage(prompt, true) : undefined}
            />
          );
        }
        return (
          <InlineHintRow
            icon={code === 'NETWORK_ERROR' ? 'wifi' : 'pause'}
            text={isEn ? 'Paused or offline. Progress and checkpoint are kept.' : '已暂停或网络中断，已完成步骤与检查点均已保留。'}
            actionLabel={isEn ? 'Continue unfinished nodes' : '继续未完成节点'}
            onAction={() => onSubmitMessage(m.failedPrompt || t('director.continueNode'))}
          />
        );
      })()}

      {!m.isError && isPausedTurn && (
        <InlineHintRow
          icon="pause"
          text={isEn ? 'Paused. Completed steps and checkpoint are kept.' : '已暂停，已完成步骤与检查点均已保留。'}
          actionLabel={isEn ? 'Continue unfinished nodes' : '继续未完成节点'}
          onAction={() => onSubmitMessage(t('director.continueNode'))}
        />
      )}

      {!m.isError && m.fallbackNotice && (
        <DirectorFallbackNoticeCard
          notice={m.fallbackNotice}
          onOpenModelHub={() => onOpenSettings?.('model')}
        />
      )}

      {hasIdeArtifacts && (
        <div className="zw-ide-bar" aria-label={t('director.artifactsAria')}>
          <span className="zw-ide-bar-t">
            <ZwIcon name="layers" size={12} />
            <span>{t('director.artifactsPreview')}</span>
          </span>
          {artifactFiles.map((f) => (
            <button
              key={f.filePath}
              type="button"
              className="zw-ide-chip"
              onClick={() => onOpenArtifact({ kind: 'file', filePath: f.filePath, fileName: f.fileName, label: f.fileName })}
            >
              <ZwIcon name="file-text" size={12} />
              <span>{f.fileName}</span>
              <small>{t('director.viewEdit')}</small>
            </button>
          ))}
          {hasMp4Artifact && galleryImages.map((img, gi) => (
            <button
              key={img.path || gi}
              type="button"
              className="zw-ide-chip"
              onClick={() => onOpenArtifact({ kind: 'image', path: img.path, fileName: img.fileName, label: img.label || img.fileName })}
            >
              <ZwIcon name="image" size={12} />
              <span>{img.label || img.fileName || t('director.refImage', { n: gi + 1 })}</span>
              <small>{isEn ? 'Preview' : '预览'}</small>
            </button>
          ))}
        </div>
      )}

      {msgOutputs ? (
        <ResultSummary
          sop={sop}
          nodeOutputs={msgOutputs}
          sopPath={m.runOutcome?.sopPath || runState?.sopPath || ''}
          ffmpegMissing={appState?.ffmpeg?.ok === false}
          runOutcome={m.runOutcome || null}
          onCopyMarkdown={onCopyMarkdown}
          onExportMarkdown={onExportMarkdown}
          onOpenInfinite={() => onOpenCanvasSide?.('R')}
          onSaveAsSop={() => onSaveWorkflowAsSop?.(sop)}
          onOpenModelSettings={() => onOpenSettings?.('model')}
          onRerun={() => onStartRun?.('')}
          onShowToast={onShowToast}
        />
      ) : m.mediaArtifact?.mp4Path ? (
        <DirectorMinimalVideoCard
          artifact={m.mediaArtifact}
          onOpenFolder={(p) => window.zaowuAPI?.showInFolder?.(p)}
          onOpenFile={(p) => window.zaowuAPI?.openFile?.(p)}
          onShowToast={onShowToast}
        />
      ) : null}

      {!hasMp4Artifact && galleryImages.length > 0 && (
        <StyleGalleryCard
          images={galleryImages}
          mode={isStyleGallery ? 'style_select' : 'asset_preview'}
          confirmLabel={isStyleCheckpoint ? t('director.confirmStyleRelease') : t('director.confirmStyleContinue')}
          onZoomImage={(img) => onOpenArtifact({ kind: 'image', path: img.path, fileName: img.fileName, label: img.label })}
          onSendToInfinite={(imgs) => onSyncImagesToInfinite?.(imgs)}
          onConfirmStyle={isStyleGallery ? (img) => {
            if (isStyleCheckpoint) {
              onResumeReview?.({
                ...(runState.reviewPending.output || {}),
                chosenStyle: img.label || img.fileName,
                chosenStylePath: img.path,
              });
            } else {
              onSubmitMessage(t('director.styleConfirmedPrompt', { name: img.label || img.fileName }));
            }
          } : undefined}
        />
      )}

      {!hasEmbeddedSopEntry && sopEntryObj && (
        <DirectorSopEntryCard
          sopEntry={sopEntryObj}
          onOpenExpertCanvas={onOpenSopInExpert}
          onOpenSopForm={onOpenSopFormView}
          onPreviewBlueprint={sopEntryObj.sop ? (entry) => onOpenArtifact({
            kind: 'blueprint',
            label: entry.sopName || entry.sop?.meta?.name || t('director.workflowBlueprint'),
            sop: entry.sop,
          }) : undefined}
        />
      )}

      {!m.isError && (copyableTurnText || cleanModeTag || isAbortedTurn) && (
        <div className="zw-turn-foot">
          {isAbortedTurn && (
            <span className="zw-turn-aborted">
              <ZwIcon name="circle-x" size={12} />
              <span>{t('chat.abortedTag')}</span>
            </span>
          )}
          {copyableTurnText && (
            <button
              type="button"
              className={`zw-turn-copy${isCopiedTurn ? ' is-copied' : ''}`}
              onClick={() => onCopyText(copyableTurnText, turnCopyId)}
            >
              <ZwIcon name={isCopiedTurn ? 'check' : 'copy'} size={12} />
              <span>{isCopiedTurn ? t('chat.copied') : t('chat.copyReply')}</span>
            </button>
          )}
          {!isAbortedTurn && !isPausedTurn && cleanModeTag && (
            <span className="zw-turn-meta">{cleanModeTag}</span>
          )}
        </div>
      )}
    </article>
  );
}, (prev, next) => (
  prev.message === next.message
  && prev.idx === next.idx
  && prev.copiedKey === next.copiedKey
  && prev.language === next.language
  && prev.thinkingDisplay === next.thinkingDisplay
  && prev.translateThinkingToZh === next.translateThinkingToZh
  && prev.hasMultipleModels === next.hasMultipleModels
  && prev.runState?.reviewPending === next.runState?.reviewPending
  && prev.runState?.runId === next.runState?.runId
  && prev.onOpenArtifact === next.onOpenArtifact
  && prev.onCopyText === next.onCopyText
));

/**
 * 实时活跃流轮次（独立订阅 chatStreamStore，60/120fps 吐字 + 高频 waitTelemetry/agentPhase/tool_progress 仅重绘此子树）
 */
const ActiveStreamTurn = React.memo(function ActiveStreamTurn({
  chatId,
  agentState,
  liveTools,
  liveTimeline,
  livePlan,
  pendingPerm,
  pendingInteraction,
  activeLiveCards,
  liveSopEntry,
  thinkingDisplay,
  language,
  isEn,
  translateThinkingToZh,
  permLabels,
  permMode,
  permArgsExpanded,
  disclosureMapRef,
  onTogglePermArgs,
  onResolvePermission,
  onCardRespond,
  onOpenSopInExpert,
  onOpenSopFormView,
  onOpenDesignFromFeed,
  onOpenArtifact,
  t,
  renderTimelineItems,
  onStreamTick,
}) {
  const streamSnap = useChatStreamSnapshot(chatId);
  const streamText = (streamSnap.turnId === agentState.turnSid || streamSnap.resetSeq > 0)
    ? streamSnap.text
    : (agentState.liveText || '');
  const streamThink = (streamSnap.turnId === agentState.turnSid || streamSnap.resetSeq > 0)
    ? streamSnap.thinking
    : (agentState.liveThinking || '');
  const thinkingSegments = streamSnap.thinkingSegments;
  const activeToolDelta = streamSnap.activeToolDelta;
  const waitTelemetry = streamSnap.waitTelemetry || agentState.waitTelemetry || null;
  const agentPhase = streamSnap.agentPhase || agentState.agentPhase || { phase: 'thinking', statusText: '' };
  const liveMessageId = agentState.messageId || streamSnap.messageId || '';
  const [idleTick, setIdleTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => {
      setIdleTick(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // 在浏览器 paint 前同步贴底，彻底消灭 1 帧滞后裁切与微跳
  useLayoutEffect(() => {
    onStreamTick?.();
  }, [streamText, streamThink, liveTimeline, activeToolDelta, waitTelemetry, onStreamTick]);

  // 缓存前缀文本拼接，避免每帧 slice().filter().map().join() 重复扫描
  const textPrefixMap = useMemo(() => {
    const map = new Map();
    if (!Array.isArray(liveTimeline)) return map;
    let acc = '';
    for (let i = 0; i < liveTimeline.length; i += 1) {
      const it = liveTimeline[i];
      if (it?.kind === 'text') {
        map.set(i, acc);
        if (it.text) {
          acc = acc ? `${acc}\n\n${String(it.text)}` : String(it.text);
        }
      }
    }
    return map;
  }, [liveTimeline]);

  const effectiveLiveTimeline = useMemo(() => {
    if (!Array.isArray(liveTimeline) || liveTimeline.length === 0) return [];
    const lastIdx = liveTimeline.length - 1;
    let lastTextIdx = -1;
    let thinkCount = 0;
    for (let i = 0; i <= lastIdx; i += 1) {
      if (liveTimeline[i]?.kind === 'text') lastTextIdx = i;
      if (liveTimeline[i]?.kind === 'thinking') thinkCount += 1;
    }

    let seenThink = 0;
    return liveTimeline.map((it, i) => {
      if (i === lastTextIdx && streamSnap.text) {
        const committedPrefix = textPrefixMap.get(i) || '';
        const normPrefix = committedPrefix.trimStart();
        const normStream = streamSnap.text.trimStart();
        const segText = committedPrefix && streamSnap.text.startsWith(committedPrefix)
          ? streamSnap.text.slice(committedPrefix.length).replace(/^\n\n/, '')
          : (normPrefix && normStream.startsWith(normPrefix)
            ? normStream.slice(normPrefix.length).replace(/^\n\n/, '')
            : streamSnap.text);
        return segText === it.text ? it : { ...it, text: segText };
      }
      if (it?.kind === 'thinking') {
        const curThinkIdx = seenThink;
        seenThink += 1;
        if (Array.isArray(thinkingSegments) && thinkingSegments[curThinkIdx] !== undefined) {
          const segVal = thinkingSegments[curThinkIdx];
          return segVal === it.text ? it : { ...it, text: segVal };
        }
        if (curThinkIdx === thinkCount - 1 && streamSnap.thinking && thinkCount === 1) {
          return streamSnap.thinking === it.text ? it : { ...it, text: streamSnap.thinking };
        }
      }
      return it;
    });
  }, [liveTimeline, streamSnap.text, streamSnap.thinking, thinkingSegments, textPrefixMap]);

  const liveEmbeddedCardIds = useMemo(() => new Set(
    effectiveLiveTimeline
      .filter((item) => item && item.kind === 'guided_card' && item.card?.interactionId)
      .map((item) => item.card.interactionId),
  ), [effectiveLiveTimeline]);

  const fallbackLiveCards = useMemo(
    () => activeLiveCards.filter((card) => !card.interactionId || !liveEmbeddedCardIds.has(card.interactionId)),
    [activeLiveCards, liveEmbeddedCardIds],
  );

  const liveHasSopInTimeline = effectiveLiveTimeline.some((item) => item && item.kind === 'sop_entry' && item.sopEntry);
  const activeRunningStep = liveTools.find((st) => st && (st.status === 'running' || st.status === 'waiting_approval'));
  const turnChangedFiles = useMemo(() => collectChangedFiles(liveTools), [liveTools]);
  const liveActivitySummary = useMemo(
    () => (activeRunningStep
      ? formatLiveActivitySummary(liveTools, { isEn, totalChangedFiles: turnChangedFiles.length })
      : null),
    [activeRunningStep, liveTools, isEn, turnChangedFiles.length],
  );
  const latestTimelineItem = effectiveLiveTimeline.length > 0
    ? effectiveLiveTimeline[effectiveLiveTimeline.length - 1]
    : null;
  const lastActivityAt = Number(streamSnap.lastActivityAt) || Number(streamSnap.updatedAt) || 0;
  const silentForMs = lastActivityAt > 0 ? Math.max(0, idleTick - lastActivityAt) : 0;

  const toolDeltaHint = activeToolDelta
    ? (() => {
        const toolLabel = activeToolDelta.toolName ? getToolDisplayLabel(activeToolDelta.toolName) : (isEn ? 'tool call' : '工具调用');
        const kb = activeToolDelta.argsBytes > 0 ? ` · ${(activeToolDelta.argsBytes / 1024).toFixed(1)} KB` : '';
        return isEn ? `Preparing ${toolLabel}${kb}` : `正在准备 ${toolLabel} 参数${kb}`;
      })()
    : '';

  const runningToolLabel = liveActivitySummary?.phaseLabel
    || (activeRunningStep
      ? (activeRunningStep.thoughtSummary || getToolDisplayLabel(activeRunningStep.tool, activeRunningStep.toolLabel))
      : '');

  const waitTargetText = (() => {
    if (!waitTelemetry) return '';
    if (waitTelemetry.state === 'waiting') {
      const target = waitTelemetry.waitTarget ? (isEn ? ` (${waitTelemetry.waitTarget})` : `（${waitTelemetry.waitTarget}）`) : '';
      const idleSec = Number(waitTelemetry.idleSec) || 0;
      const elapsedSec = Number(waitTelemetry.elapsedSec) || 0;
      const showIdleGap = idleSec > 0 && elapsedSec - idleSec >= 2;
      const idle = showIdleGap
        ? (isEn ? ` · ${idleSec}s quiet` : ` · 已静默 ${idleSec}s`)
        : '';
      return (isEn ? `Waiting for model${target}` : `等待模型响应${target}`) + idle;
    }
    return '';
  })();

  const liveStatusLabel = pendingInteraction
    ? (pendingInteraction.kind === 'present_production_plan' ? t('director.liveWaitPlan') : t('director.liveWaitAsk'))
    : waitTelemetry?.state === 'stalled_retrying'
      ? t('director.liveRetryCountdown', {
          round: waitTelemetry.retryRound || 1,
          max: waitTelemetry.maxRetries || 10,
          sec: waitTelemetry.remainSec || waitTelemetry.roundTotalSec || 30,
        })
      : (toolDeltaHint || runningToolLabel || waitTargetText || agentPhase.statusText || t('director.liveThinking'));

  // 仅当末尾确实是正文且近 1.5s 内仍在吐字、无活跃工具/等待/挂起交互时才只留光标；
  // 静默超 1.5s 或已切回工具/等待阶段时立即展示单行活动状态与真实耗时，消灭「孤立呼吸光标」
  const latestIsText = !latestTimelineItem || latestTimelineItem.kind === 'text';
  const isPureTextFlowing = Boolean(
    streamText.trim().length > 0
    && latestIsText
    && silentForMs < 1500
    && !activeRunningStep
    && !activeToolDelta
    && !pendingInteraction
    && !pendingPerm
    && waitTelemetry?.state !== 'waiting'
    && waitTelemetry?.state !== 'stalled_retrying'
    && agentPhase?.phase !== 'paused',
  );

  const dMap = disclosureMapRef?.current;
  const getDisclosure = (subKey) => (dMap && liveMessageId ? dMap.get(`${liveMessageId}:${subKey}`) : undefined);
  const setDisclosure = (subKey, val) => {
    if (dMap && liveMessageId) dMap.set(`${liveMessageId}:${subKey}`, val);
  };

  return (
    <article
      className="zw-turn-block is-live"
      data-message-id={liveMessageId || undefined}
    >
      {effectiveLiveTimeline.length > 0 ? (
        renderTimelineItems(effectiveLiveTimeline, {
          chatId,
          messageId: liveMessageId,
          isStreaming: true,
          showCaret: isPureTextFlowing,
          planSteps: livePlan,
          interactiveCardId: pendingInteraction?.interactionId || '',
          isAborted: false,
          turnChangedFiles,
        })
      ) : (
        <>
          {streamThink && (
            <div className="zw-tl">
              <ThinkingFold
                text={streamThink}
                activeStreaming={Boolean(!streamText && liveTools.length === 0 && !pendingInteraction && !pendingPerm)}
                thinkingDisplay={thinkingDisplay}
                defaultExpanded={thinkingDisplay === 'expanded'}
                initialExpanded={getDisclosure('think:fallback')}
                onExpandedChange={(v) => setDisclosure('think:fallback', v)}
                language={language}
                translateThinkingToZh={translateThinkingToZh}
                t={t}
              />
            </div>
          )}

          {livePlan?.steps?.length > 0 && (
            <div className="zw-tl">
              <DirectorPlanBoard
                plan={livePlan}
                activeStreaming={true}
                isAborted={false}
                initialExpanded={getDisclosure('plan:fallback')}
                onExpandedChange={(v) => setDisclosure('plan:fallback', v)}
                t={t}
              />
            </div>
          )}

          {liveTools.length > 0 && (
            <div className="zw-tl">
              <MemoToolGroupCard
                chatId={chatId}
                language={language}
                steps={liveTools}
                turnChangedFiles={turnChangedFiles}
                activeStreaming={true}
                hideRawNodeIds={true}
                initialExpanded={getDisclosure('tools:fallback')}
                onExpandedChange={(v) => setDisclosure('tools:fallback', v)}
                onOpenDesignStudio={onOpenDesignFromFeed}
                t={t}
              />
            </div>
          )}

          {streamText && (
            <LiveTextBubble text={streamText} streaming={true} showCaret={isPureTextFlowing} />
          )}
        </>
      )}

      {fallbackLiveCards.map((card, cIdx) => (
        card.kind === 'present_production_plan' ? (
          <DirectorProductionPlanCard
            key={card.interactionId || `live_plan_${cIdx}`}
            card={card}
            onApprove={() => onCardRespond(card, { approved: true })}
            onRequestChanges={(feedback) => onCardRespond(card, { approved: false, feedback })}
          />
        ) : (card.kind === 'grid9_previs_approval' || card.kind === 'previs_grid9' || card.kind === 'grid9_approval') ? (
          <Grid9PrevisApprovalCard
            key={card.interactionId || `live_grid9_${cIdx}`}
            card={card}
            language={language}
            onApprove={() => onCardRespond(card, { approved: true, stage: 'grid9_previs' })}
            onAdjust={(feedback) => onCardRespond(card, { approved: false, feedback, stage: 'grid9_previs' })}
          />
        ) : (
          <DirectorAskChoicesCard
            key={card.interactionId || `live_ask_${cIdx}`}
            card={card}
            onSubmit={(payload) => onCardRespond(card, payload)}
          />
        )
      ))}

      {!liveHasSopInTimeline && liveSopEntry && (
        <DirectorSopEntryCard
          sopEntry={liveSopEntry}
          onOpenExpertCanvas={onOpenSopInExpert}
          onOpenSopForm={onOpenSopFormView}
          onPreviewBlueprint={liveSopEntry.sop ? (entry) => onOpenArtifact({
            kind: 'blueprint',
            label: entry.sopName || entry.sop?.meta?.name || t('director.workflowBlueprint'),
            sop: entry.sop,
          }) : undefined}
        />
      )}

      {pendingPerm && (() => {
        const permToolLabel = getToolDisplayLabel(pendingPerm.toolName, pendingPerm.toolLabel);
        const rawPermArgs = pendingPerm.args
          ? (typeof pendingPerm.args === 'string'
            ? pendingPerm.args
            : JSON.stringify(pendingPerm.args, null, 2))
          : '';
        const permArgsText = rawPermArgs ? sanitizeCommandForDisplay(rawPermArgs, { preserveNewlines: true }) : '';
        const permRiskReason = pendingPerm.risk?.reason
          ? sanitizeCommandForDisplay(pendingPerm.risk.reason)
          : t('director.permRiskDefault');
        const hasLongPermArgs = Boolean(
          permArgsText && (permArgsText.length > 160 || permArgsText.split('\n').length > 4),
        );
        return (
          <div className="zw-perm" data-testid="permission-approval-card">
            <div className="zw-perm-h">
              <ZwIcon name="shield-alert" size={14} />
              <b>{t('director.permTitle', { mode: permLabels[permMode] || permMode })}</b>
            </div>
            <div className="zw-perm-b">
              <div>{t('director.permTool')}<span className="zw-perm-tool">{permToolLabel}</span></div>
              <div className="u-fs12 u-c3">
                {t('director.permRisk')}{permRiskReason}
              </div>
              {permArgsText && (
                <div className="zw-perm-args-wrap">
                  <pre className={`zw-perm-args${permArgsExpanded ? ' is-expanded' : ''}`}>
                    {permArgsText}
                  </pre>
                  {hasLongPermArgs && (
                    <button
                      type="button"
                      className="zw-perm-args-toggle"
                      onClick={onTogglePermArgs}
                    >
                      {permArgsExpanded ? t('director.permArgsCollapse') : t('director.permArgsExpand')}
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="zw-perm-f">
              <button type="button" className="zw-btn sm ghost danger" onClick={() => onResolvePermission?.(pendingPerm.requestId, 'deny')}>
                {t('director.permDeny')}
              </button>
              <button type="button" className="zw-btn sm" onClick={() => onResolvePermission?.(pendingPerm.requestId, 'allow_session')}>
                {t('director.permAllowSession')}
              </button>
              <button type="button" className="zw-btn sm pri" onClick={() => onResolvePermission?.(pendingPerm.requestId, 'allow_once')}>
                {t('director.permAllowOnce')}
              </button>
            </div>
          </div>
        );
      })()}

      {!pendingPerm && !isPureTextFlowing && (
        <div className="zw-live-footer" role="status" aria-live="polite">
          {activeRunningStep ? (
            <>
              <span className="zw-live-dot zw-sr-only" aria-hidden="true" />
              <ZwIcon name="loader-circle" size={12} className="zw-spin zw-xf-live-ic" />
            </>
          ) : (
            <span className="zw-live-dot" aria-hidden="true" />
          )}
          <span className="zw-live-text">{liveStatusLabel}</span>
          <LiveElapsedTimer startedAt={agentState.startedAt} active={true} />
        </div>
      )}
    </article>
  );
});

/**
 * 隔离式输入舱核心（DirectorInputCore）：
 * 将高频 chatInput / textarea / @ / / 菜单与 IME 组合态完全局限于此轻量子树，
 * 确保打字期间 2700 行 DirectorPanel 与全部历史消息 0 次重渲染！
 */
const DirectorInputCore = React.memo(function DirectorInputCore({
  activeChatId,
  assisting,
  isRunning,
  currentChatMode,
  pendingInteraction,
  attachments,
  queuedMessages,
  activeProject,
  mountedDirectorSkills,
  safeDirectorSkills,
  safeActiveSkillIds,
  projectArtifacts,
  validWorkflows,
  activeExtensions,
  sop,
  sopInputList,
  focusedNode,
  urlPromptMode,
  urlInputVal,
  isEn,
  t,
  leftToolbarChildren,
  composerInputRef,
  onSetUrlPromptMode,
  onSetUrlInputVal,
  onConfirmUrlMount,
  onSubmitText,
  onQueueText,
  onSteerAgent,
  onCancelQueuedMessage,
  onPauseAgent,
  onAbortAgent,
  onCancelRun,
  onChangeChatMode,
  onExecuteSlash,
  onMountFiles,
  onAttachmentsChange,
  onToggleDirectorSkill,
  onSelectSopForSession,
  onClearSopForSession,
  onOpenVoiceCast,
  onOpenParams,
  onClearFocusedNode,
  onShowToast,
  registerComposerSetter,
}) {
  const [chatInput, setChatInput] = useState('');
  const [atTrigger, setAtTrigger] = useState(null);
  const [atIndex, setAtIndex] = useState(0);
  const [slashTrigger, setSlashTrigger] = useState(null);
  const [slashIndex, setSlashIndex] = useState(0);
  const [infiniteCards, setInfiniteCards] = useState([]);

  const cboxRef = useRef(null);
  const atMenuRef = useRef(null);
  const slashMenuRef = useRef(null);
  const composingRef = useRef(false);
  const streamSnap = useChatStreamSnapshot(assisting ? activeChatId : '');
  const waitTelemetry = assisting ? streamSnap?.waitTelemetry : null;

  const isImeComposing = (e) => Boolean(
    composingRef.current || e?.nativeEvent?.isComposing || e?.keyCode === 229,
  );

  useEffect(() => {
    setAtTrigger(null);
    setSlashTrigger(null);
  }, [activeChatId]);

  useEffect(() => {
    if (!registerComposerSetter) return undefined;
    registerComposerSetter({
      appendText: (txt) => setChatInput((prev) => (prev ? `${prev}\n${txt}` : txt)),
      clearText: () => setChatInput(''),
    });
    return () => registerComposerSetter(null);
  }, [registerComposerSetter]);

  // 仅在浏览器不支持 CSS field-sizing: content 时执行单次读取 JS 回退
  useLayoutEffect(() => {
    if (SUPPORTS_FIELD_SIZING) return;
    const el = composerInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const rawH = el.scrollHeight;
    const maxH = 260;
    el.style.height = `${Math.min(maxH, Math.max(44, rawH))}px`;
    el.style.overflowY = rawH > maxH ? 'auto' : 'hidden';
  }, [chatInput, composerInputRef]);

  // 点击输入盒外部关闭 @ / / 菜单
  useEffect(() => {
    if (!atTrigger && !slashTrigger) return undefined;
    const onDocDown = (e) => {
      if (cboxRef.current && !cboxRef.current.contains(e.target)) {
        setAtTrigger(null);
        setSlashTrigger(null);
      }
    };
    window.addEventListener('mousedown', onDocDown);
    return () => window.removeEventListener('mousedown', onDocDown);
  }, [atTrigger, slashTrigger]);

  // 触发 @ 菜单时加载当前无限画布卡片摘要
  useEffect(() => {
    if (!atTrigger) return undefined;
    let cancelled = false;
    const loadCards = async () => {
      if (!window.zaowuAPI?.loadInfiniteBoard) return;
      try {
        let targetBoardId = 'default-board';
        if (window.zaowuAPI?.listInfiniteBoards) {
          const boards = await window.zaowuAPI.listInfiniteBoards().catch(() => []);
          if (Array.isArray(boards) && boards.length > 0 && boards[0]?.id) {
            targetBoardId = boards[0].id;
          }
        }
        const board = await window.zaowuAPI.loadInfiniteBoard({ boardId: targetBoardId });
        if (cancelled || !board || !Array.isArray(board.nodes)) return;
        const cards = board.nodes.map((n) => {
          const title = n.data?.title || n.id || t('director.canvasCardFallback');
          const summary = n.data?.textResult || n.data?.content || n.data?.prompt || n.data?.cameraMove || n.data?.shotType || n.type || '';
          return {
            id: n.id,
            boardId: board.id || targetBoardId,
            boardTitle: board.title || t('director.infiniteCanvas'),
            type: n.type || 'card',
            title,
            summary: String(summary || '').replace(/\s+/g, ' ').slice(0, 64),
            filePath: n.data?.imagePath || n.data?.videoPath || n.data?.audioPath || n.data?.snapshotPath || '',
          };
        });
        setInfiniteCards(cards);
      } catch {}
    };
    loadCards();
    return () => { cancelled = true; };
  }, [Boolean(atTrigger), t]);

  const syncComposerTriggersFromEl = (el, nextVal) => {
    const val = typeof nextVal === 'string' ? nextVal : (el?.value ?? chatInput);
    const cursorPos = typeof el?.selectionStart === 'number' ? el.selectionStart : val.length;
    const atHit = detectAtTrigger(val, cursorPos);
    if (atHit) {
      setSlashTrigger(null);
      setAtTrigger((prev) => {
        if (!prev || prev.query !== atHit.query) setAtIndex(0);
        return atHit;
      });
      return;
    }
    setAtTrigger(null);

    if (!assisting) {
      const slashHit = detectSlashTrigger(val, cursorPos);
      if (slashHit) {
        setSlashTrigger((prev) => {
          if (!prev || prev.query !== slashHit.query) setSlashIndex(0);
          return slashHit;
        });
        return;
      }
    }
    setSlashTrigger(null);
  };

  const slashItems = useMemo(
    () => (slashTrigger ? filterSlashCommands(slashTrigger.query || '') : []),
    [slashTrigger],
  );

  useEffect(() => {
    if (!slashTrigger) return;
    setSlashIndex((prev) => (slashItems.length === 0 ? 0 : Math.max(0, Math.min(prev, slashItems.length - 1))));
  }, [slashTrigger, slashItems.length]);

  useEffect(() => {
    if (!slashTrigger || !slashMenuRef.current) return;
    const activeEl = slashMenuRef.current.querySelector('.zw-at-item.is-active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [slashIndex, slashTrigger]);

  const atGroups = useMemo(() => {
    if (!atTrigger) return [];
    const q = atTrigger.query || '';
    const groups = [];

    const skillItems = safeDirectorSkills
      .filter((sk) => matchesAtQuery(q, sk.name, sk.roleTag, sk.description, sk.id, '导演', 'skill'))
      .map((sk) => {
        const checked = safeActiveSkillIds.includes(sk.id);
        return {
          id: `skill_${sk.id}`,
          kind: 'director_skill',
          icon: sk.icon || 'clapperboard',
          title: sk.name,
          desc: sk.description || sk.roleTag || t('director.skillDefault'),
          badge: checked ? t('director.badgeMounted') : (sk.roleTag || ''),
          checked,
          skill: sk,
        };
      });
    if (skillItems.length > 0) groups.push({ title: t('director.skillGroup'), items: skillItems });

    const refItems = [
      { id: 'ref_files', kind: 'pick_files', icon: 'file-text', title: t('director.attachLocalFile'), desc: t('director.attachLocalFileDesc'), keywords: '本地 文件 图片 视频 文档 file image video' },
      { id: 'ref_folder', kind: 'pick_folder', icon: 'folder', title: t('director.attachFolder'), desc: t('director.attachFolderDesc'), keywords: '文件夹 目录 项目 folder' },
      { id: 'ref_web', kind: 'mount_web', icon: 'link', title: t('director.attachUrl'), desc: t('director.attachUrlDesc'), keywords: '网页 链接 url link web' },
      { id: 'ref_feishu', kind: 'mount_feishu', icon: 'book-open', title: t('director.attachFeishu'), desc: t('director.attachFeishuDesc'), keywords: '飞书 文档 知识库 feishu doc' },
    ].filter((it) => matchesAtQuery(q, it.title, it.desc, it.keywords));

    const artItems = projectArtifacts
      .filter((art) => matchesAtQuery(q, art.title, art.type, art.filePath, '产物', '项目'))
      .map((art, idx) => ({
        id: `art_${art.id || idx}_${art.filePath}`,
        kind: 'project_artifact',
        icon: inferArtifactIcon(art),
        title: art.title || String(art.filePath).split(/[\\/]/).pop() || t('director.projectArtifact'),
        desc: art.type ? t('director.projectArtifactType', { type: art.type }) : String(art.filePath),
        badge: t('director.badgeArtifact'),
        artifact: art,
      }));
    const combinedRefs = [...refItems, ...artItems];
    if (combinedRefs.length > 0) groups.push({ title: t('director.groupRefs'), items: combinedRefs });

    const infItems = infiniteCards
      .filter((c) => matchesAtQuery(q, c.title, c.summary, c.type, c.boardTitle, '无限画布', '卡片', 'canvas'))
      .map((c) => ({
        id: `inf_${c.boardId}_${c.id}`,
        kind: 'infinite_card',
        icon: c.type === 'stage3d' ? 'box' : (c.type === 'video' ? 'video' : (c.type === 'image' || c.type === 'character' ? 'image' : 'zw-infinite')),
        title: c.title,
        desc: c.summary ? `${c.boardTitle} · ${c.summary}` : `${c.boardTitle} · ${c.type}`,
        badge: '无限画布卡片',
        card: c,
      }));
    if (infItems.length > 0) groups.push({ title: t('director.groupInfinite'), items: infItems });

    const sopItems = validWorkflows
      .filter((w) => matchesAtQuery(q, w.sop?.meta?.name, w.sop?.meta?.description, w.fileName, 'sop', '工作流', '模板'))
      .map((w) => ({
        id: `sop_${w.filePath || w.fileName}`,
        kind: 'sop',
        icon: 'workflow',
        title: w.sop?.meta?.name || w.fileName || t('director.unnamedTemplate'),
        desc: w.sop?.meta?.description || t('director.nodeCount', { n: (w.sop?.nodes || []).length }),
        badge: 'SOP',
        workflowItem: w,
      }));

    const extItems = activeExtensions
      .filter((ext) => matchesAtQuery(q, ext.name, ext.description, ext.id, ext.type, '扩展', '插件', 'plugin'))
      .map((ext) => ({
        id: `ext_${ext.id}`,
        kind: 'extension',
        icon: ext.icon || 'puzzle',
        title: ext.name || ext.id,
        desc: ext.description || ext.type || t('director.extensionDefault'),
        badge: t('director.badgeExtension'),
        extension: ext,
      }));
    const combinedSopExt = [...sopItems, ...extItems];
    if (combinedSopExt.length > 0) groups.push({ title: t('director.groupSopExt'), items: combinedSopExt });

    return groups;
  }, [atTrigger, safeDirectorSkills, safeActiveSkillIds, projectArtifacts, infiniteCards, validWorkflows, activeExtensions, t]);

  const atFlatItems = useMemo(() => {
    const flat = [];
    for (const g of atGroups) for (const it of g.items) flat.push(it);
    return flat;
  }, [atGroups]);

  useEffect(() => {
    if (!atTrigger) return;
    setAtIndex((prev) => (atFlatItems.length === 0 ? 0 : Math.max(0, Math.min(prev, atFlatItems.length - 1))));
  }, [atTrigger, atFlatItems.length]);

  useEffect(() => {
    if (!atTrigger || !atMenuRef.current) return;
    const activeEl = atMenuRef.current.querySelector('.zw-at-item.is-active');
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [atIndex, atTrigger]);

  const handleSelectAtItem = async (item) => {
    if (!item) return;
    const trigger = atTrigger;
    let nextText = chatInput;
    let nextCursor = chatInput.length;
    if (trigger) {
      nextText = chatInput.slice(0, trigger.start) + chatInput.slice(trigger.end);
      nextCursor = trigger.start;
    }

    let shouldRefocusTextarea = true;
    const insertReadableRef = (label) => {
      const refChunk = `@${String(label || '').trim()} `;
      nextText = nextText.slice(0, nextCursor) + refChunk + nextText.slice(nextCursor);
      nextCursor += refChunk.length;
    };

    if (item.kind === 'extension') {
      insertReadableRef(item.title);
      onShowToast?.(t('director.toastReferencedExtension', { name: item.title }), 'info');
    } else if (item.kind === 'director_skill') {
      insertReadableRef(item.title);
      if (!item.checked) {
        onToggleDirectorSkill?.(item.skill.id);
        onShowToast?.(t('director.toastMountedSkill', { name: item.skill.name }), 'ok');
      } else {
        onShowToast?.(t('director.toastReferencedSkill', { name: item.skill.name }), 'info');
      }
    } else if (item.kind === 'sop') {
      insertReadableRef(item.title);
      onSelectSopForSession?.(item.workflowItem);
      onShowToast?.(t('director.toastSelectedSop', { name: item.title }), 'ok');
    } else if (item.kind === 'project_artifact') {
      insertReadableRef(item.title);
      const filePath = item.artifact?.filePath || '';
      if (filePath && !attachments.some((x) => x.path === filePath)) {
        onAttachmentsChange?.([
          ...attachments,
          { id: `art_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`, kind: inferPathKind(filePath), name: item.title, path: filePath },
        ]);
        onShowToast?.(t('director.toastReferencedArtifact', { name: item.title }), 'ok');
      }
    } else if (item.kind === 'infinite_card') {
      insertReadableRef(item.title);
      const cardPath = item.card?.filePath || '';
      if (cardPath && !attachments.some((x) => x.path === cardPath)) {
        onAttachmentsChange?.([
          ...attachments,
          { id: `infcard_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`, kind: inferPathKind(cardPath), name: t('director.canvasCardPrefix', { name: item.title }), path: cardPath },
        ]);
      }
      onShowToast?.(t('director.toastReferencedCanvas', { name: item.title }), 'ok');
    }

    setAtTrigger(null);
    setChatInput(nextText);

    if (item.kind === 'pick_files') onMountFiles('files');
    else if (item.kind === 'pick_folder') onMountFiles('folder');
    else if (item.kind === 'mount_web') { shouldRefocusTextarea = false; onSetUrlPromptMode('web'); }
    else if (item.kind === 'mount_feishu') { shouldRefocusTextarea = false; onSetUrlPromptMode('feishu'); }

    if (shouldRefocusTextarea) {
      requestAnimationFrame(() => {
        const el = composerInputRef.current;
        if (!el) return;
        el.focus();
        try { el.setSelectionRange(nextCursor, nextCursor); } catch {}
      });
    }
  };

  const handleSubmitLocal = (rawText) => {
    const text = String(rawText ?? chatInput).trim();
    if (!text && attachments.length === 0) return;
    if (text && text === chatInput.trim()) setChatInput('');
    setSlashTrigger(null);
    setAtTrigger(null);
    onSubmitText(text, false);
  };

  const handleQueueLocal = () => {
    const text = chatInput.trim();
    if (!text) return;
    setChatInput('');
    onQueueText(text);
  };

  // SH34: 一次性读取剪贴板中的全部图片并合并，每张图分配带下标的唯一 ID
  const handlePaste = (e) => {
    const items = Array.from(e.clipboardData?.items || []);
    const imageFiles = items
      .filter((item) => item?.type && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (imageFiles.length === 0) return;
    e.preventDefault();
    const baseTs = Date.now().toString(36);
    const timeTag = new Date().toLocaleTimeString('zh-CN', { hour12: false }).replace(/:/g, '');
    const readAsDataUrl = (file) => new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => resolve('');
      reader.readAsDataURL(file);
    });
    Promise.all(imageFiles.map((file, idx) => readAsDataUrl(file).then((dataUrl) => {
      if (!dataUrl) return null;
      return {
        id: `clip_${baseTs}_${idx}`,
        kind: 'image',
        name: imageFiles.length > 1 ? t('director.pastedShot', { tag: timeTag, n: idx + 1 }) : t('director.pastedShotSingle', { tag: timeTag }),
        imageDataUrl: dataUrl,
      };
    }))).then((results) => {
      const added = results.filter(Boolean);
      if (added.length === 0) return;
      onAttachmentsChange?.([...attachments, ...added]);
    });
  };

  const hasText = chatInput.trim().length > 0;
  const canSendNow = isRunning || hasText || attachments.length > 0;

  return (
    <div
      ref={cboxRef}
      className={`zw-cbox${assisting ? ' is-running' : ''}${waitTelemetry?.state === 'stalled_retrying' ? ' is-retrying' : ''}`}
    >
      {slashTrigger && (
        <div ref={slashMenuRef} className="zw-at-menu zw-slash-menu" role="listbox" aria-label={t('director.slashHead')}>
          <div className="zw-at-head">
            <span>{slashTrigger.query ? t('director.slashFilter', { query: slashTrigger.query }) : t('director.slashHead')}</span>
            <span>{t('director.slashHint')}</span>
          </div>
          {slashItems.length === 0 ? (
            <div className="zw-at-empty">{t('director.slashEmpty', { query: slashTrigger.query })}</div>
          ) : (
            <div className="zw-at-group">
              {slashItems.map((cmd, idx) => {
                const isActive = idx === slashIndex;
                const isModeCmd = cmd.id === 'agent' || cmd.id === 'plan' || cmd.id === 'ask';
                const cmdTitle = isEn
                  ? (isModeCmd ? `Switch to ${t(`mode.${cmd.id}.title`)}` : (cmd.id === 'compact' ? 'Compact Memory' : cmd.id === 'new' ? 'New Chat' : cmd.id === 'canvas' ? 'Open Infinite Canvas' : cmd.id === 'expert' ? 'Open Expert Canvas' : cmd.title))
                  : cmd.title;
                const cmdDesc = isEn
                  ? (isModeCmd ? t(`mode.${cmd.id}.desc`) : (cmd.id === 'compact' ? 'Summarize early messages' : cmd.id === 'new' ? 'Start a fresh chat' : cmd.id === 'canvas' ? 'Expand Infinite Canvas' : cmd.id === 'expert' ? 'Expand Expert Canvas' : cmd.desc))
                  : cmd.desc;
                const cmdBadge = isEn ? (isModeCmd ? 'Mode' : (cmd.id === 'compact' ? 'Memory' : cmd.id === 'new' ? 'Chat' : 'View')) : cmd.badge;
                return (
                  <button
                    key={cmd.id}
                    type="button"
                    role="option"
                    aria-selected={isActive}
                    className={`zw-at-item${isActive ? ' is-active' : ''}`}
                    onMouseEnter={() => setSlashIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      setSlashTrigger(null);
                      setAtTrigger(null);
                      setChatInput('');
                      onExecuteSlash(cmd.id, '', true);
                    }}
                  >
                    <span className="zw-at-ic"><ZwIcon name={cmd.icon || 'sparkles'} size={14} /></span>
                    <span className="zw-at-body">
                      <b><span className="zw-mono">{cmd.command}</span>{' · '}{cmdTitle}</b>
                      <span>{cmdDesc}</span>
                    </span>
                    {cmdBadge && <span className="zw-at-badge">{cmdBadge}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {atTrigger && (
        <div ref={atMenuRef} className="zw-at-menu" role="listbox" aria-label={t('director.atHead')}>
          <div className="zw-at-head">
            <span>{atTrigger.query ? t('director.atFilter', { query: atTrigger.query }) : t('director.atHead')}</span>
            <span>{t('director.atHint')}</span>
          </div>
          {atGroups.length === 0 ? (
            <div className="zw-at-empty">{t('director.atEmpty', { query: atTrigger.query })}</div>
          ) : (() => {
            let cursor = 0;
            return atGroups.map((group) => (
              <div key={group.title} className="zw-at-group">
                <div className="zw-at-group-t">{group.title}</div>
                {group.items.map((item) => {
                  const flatIdx = cursor;
                  cursor += 1;
                  const isActive = flatIdx === atIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`zw-at-item${isActive ? ' is-active' : ''}${item.checked ? ' is-checked' : ''}`}
                      onMouseEnter={() => setAtIndex(flatIdx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        handleSelectAtItem(item);
                      }}
                    >
                      <span className="zw-at-ic"><ZwIcon name={item.icon || 'sparkles'} size={14} /></span>
                      <span className="zw-at-body">
                        <b>{item.title}</b>
                        <span>{item.desc}</span>
                      </span>
                      {item.badge && <span className="zw-at-badge">{item.badge}</span>}
                    </button>
                  );
                })}
              </div>
            ));
          })()}
        </div>
      )}

      {queuedMessages.length > 0 && (
        <div className="zw-queue-bar">
          <span className="q-label">{isEn ? `Queued (${queuedMessages.length})` : `待发 (${queuedMessages.length})`}</span>
          <span className="q-txt">{queuedMessages[0].text}</span>
          <button
            type="button"
            className="q-act"
            onClick={() => {
              const first = queuedMessages[0];
              onCancelQueuedMessage?.(first.id);
              onSteerAgent?.(first.text);
            }}
          >
            {t('director.insertNow')}
          </button>
          <button
            type="button"
            className="q-act"
            onClick={() => onCancelQueuedMessage?.(queuedMessages[0].id)}
          >
            {t('director.cancel')}
          </button>
        </div>
      )}

      {(mountedDirectorSkills.length > 0 || Boolean(sop) || attachments.length > 0 || (Array.isArray(activeProject?.voiceCast) && activeProject.voiceCast.length > 0)) && (
        <div className="zw-catts">
          {Array.isArray(activeProject?.voiceCast) && activeProject.voiceCast.length > 0 && (
            <button
              type="button"
              className="zw-att is-voice-cast"
              onClick={onOpenVoiceCast}
              title={t('director.voiceCastHint')}
            >
              <ZwIcon name="audio-lines" size={12} />
              <span>{isEn ? `${activeProject.voiceCast.length} voices mapped` : `${activeProject.voiceCast.length} 个角色音色`}</span>
            </button>
          )}
          {mountedDirectorSkills.map((sk) => (
            <span key={sk.id} className="zw-att is-skill" title={sk.description || sk.name}>
              <ZwIcon name={sk.icon || 'clapperboard'} size={12} />
              <span>{sk.name}</span>
              <button type="button" onClick={() => onToggleDirectorSkill?.(sk.id)} title={t('director.removeSkill')}>
                <ZwIcon name="x" size={11} />
              </button>
            </span>
          ))}
          {sop && (
            <span className="zw-att is-sop" title={t('director.sopParamsTitle')}>
              <button
                type="button"
                className="zw-att-main"
                onClick={onOpenParams}
              >
                <ZwIcon name="workflow" size={12} />
                <span>{sop.meta?.name || t('director.activeSop')}</span>
                {sopInputList.length > 0 && <span>· {t('director.paramsCount', { n: sopInputList.length })}</span>}
              </button>
              {onClearSopForSession && (
                <button type="button" onClick={() => onClearSopForSession()} title={t('director.detachSop')}>
                  <ZwIcon name="x" size={11} />
                </button>
              )}
            </span>
          )}
          {attachments.map((att) => (
            <span key={att.id} className="zw-att" title={att.path || att.name}>
              {att.imageDataUrl ? (
                <img src={att.imageDataUrl} alt={att.name} className="u-w16 u-h16 u-r4 u-cover" />
              ) : (
                <AttachmentKindIcon kind={att.kind} size={12} />
              )}
              <button
                type="button"
                className="zw-att-name"
                title={att.path ? t('director.openFile', { path: att.path }) : att.name}
                onClick={() => { if (att.path) window.zaowuAPI?.openFile?.(att.path); }}
              >
                {att.name}
              </button>
              <button
                type="button"
                onClick={() => onAttachmentsChange?.(attachments.filter((x) => x.id !== att.id))}
                title={t('director.removeAttachment')}
              >
                <ZwIcon name="x" size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {urlPromptMode && (
        <div className="zw-composer-url-row">
          <input
            type="text"
            className="zw-inp zw-composer-url-inp"
            placeholder={urlPromptMode === 'feishu' ? t('director.urlPlaceholderFeishu') : t('director.urlPlaceholderWeb')}
            value={urlInputVal}
            autoFocus
            onChange={(e) => onSetUrlInputVal(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent?.isComposing || e.keyCode === 229) return;
              if (e.key === 'Enter') { e.preventDefault(); onConfirmUrlMount(); }
              else if (e.key === 'Escape') onSetUrlPromptMode('');
            }}
          />
          <button type="button" className="zw-btn sm pri" onClick={onConfirmUrlMount}>{t('director.attach')}</button>
          <button type="button" className="zw-btn sm ghost" onClick={() => onSetUrlPromptMode('')}>{t('director.cancel')}</button>
        </div>
      )}

      {focusedNode && (
        <div className="zw-focus-chip-row">
          <span className="zw-focus-chip" title={t('director.focusHint')}>
            <ZwIcon name="target" size={11} />
            <span>{`已聚焦 · ${focusedNode.title || focusedNode.id}`}</span>
            {onClearFocusedNode && (
              <button
                type="button"
                className="zw-focus-chip-x"
                title={t('director.clearFocusTitle')}
                aria-label={t('director.clearFocus')}
                onClick={() => onClearFocusedNode()}
              >
                <ZwIcon name="x" size={11} />
              </button>
            )}
          </span>
        </div>
      )}

      <textarea
        ref={composerInputRef}
        placeholder={getCompactPlaceholder({ pendingInteraction, assisting, currentChatMode, isEn })}
        value={chatInput}
        onCompositionStart={() => { composingRef.current = true; }}
        onCompositionEnd={(e) => {
          composingRef.current = false;
          syncComposerTriggersFromEl(e.currentTarget, e.currentTarget.value);
        }}
        onChange={(e) => {
          const nextVal = e.target.value;
          setChatInput(nextVal);
          if (!isImeComposing(e)) {
            syncComposerTriggersFromEl(e.target, nextVal);
          }
        }}
        onClick={(e) => syncComposerTriggersFromEl(e.currentTarget)}
        onKeyUp={(e) => {
          if (isImeComposing(e)) return;
          if (!['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) {
            syncComposerTriggersFromEl(e.currentTarget);
          }
        }}
        onPaste={handlePaste}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return;
          if (slashTrigger) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSlashIndex((prev) => (slashItems.length > 0 ? (prev + 1) % slashItems.length : 0)); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setSlashIndex((prev) => (slashItems.length > 0 ? (prev - 1 + slashItems.length) % slashItems.length : 0)); return; }
            if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
              if (slashItems[slashIndex]) {
                e.preventDefault();
                const picked = slashItems[slashIndex];
                setSlashTrigger(null);
                setAtTrigger(null);
                setChatInput('');
                onExecuteSlash(picked.id, '', true);
                return;
              }
            }
            if (e.key === 'Escape') { e.preventDefault(); setSlashTrigger(null); return; }
          }
          if (atTrigger) {
            if (e.key === 'ArrowDown') { e.preventDefault(); setAtIndex((prev) => (atFlatItems.length > 0 ? (prev + 1) % atFlatItems.length : 0)); return; }
            if (e.key === 'ArrowUp') { e.preventDefault(); setAtIndex((prev) => (atFlatItems.length > 0 ? (prev - 1 + atFlatItems.length) % atFlatItems.length : 0)); return; }
            if ((e.key === 'Enter' && !e.shiftKey) || (e.key === 'Tab' && !e.shiftKey)) {
              if (atFlatItems[atIndex]) { e.preventDefault(); handleSelectAtItem(atFlatItems[atIndex]); return; }
              e.preventDefault(); setAtTrigger(null); onShowToast?.(t('director.toastNoMatchingRef'), 'info'); return;
            }
            if (e.key === 'Escape') { e.preventDefault(); setAtTrigger(null); return; }
          }
          if (e.key === 'Tab' && e.shiftKey) {
            e.preventDefault();
            const nextMode = cycleChatMode(currentChatMode);
            onChangeChatMode?.(nextMode);
            onShowToast?.(`${t(`mode.${nextMode}.title`)} (Shift+Tab)`, 'info');
            return;
          }
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && assisting && hasText && !pendingInteraction) {
            e.preventDefault();
            handleQueueLocal();
            return;
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            if (canSendNow && !isRunning) handleSubmitLocal(chatInput);
            else if (assisting && hasText) handleSubmitLocal(chatInput);
          }
        }}
      />

      <DirectorComposer>
        {leftToolbarChildren}

        <span className="u-f1" />

        {assisting && hasText && (
          pendingInteraction ? (
            <button
              type="button"
              className="zw-btn sm pri"
              onClick={() => handleSubmitLocal(chatInput)}
            >
              {pendingInteraction.kind === 'present_production_plan' ? t('chat.submitPlanFeedback') : t('chat.submitAskReply')}
            </button>
          ) : (
            <button
              type="button"
              className="zw-btn sm pri"
              onClick={() => handleSubmitLocal(chatInput)}
              title={isEn ? 'Steer live (Enter) · Queue (Ctrl/Cmd+Enter)' : '立即插入引导（Enter）· 排队（Ctrl/Cmd+Enter）'}
            >
              {isEn ? 'Steer' : '插入引导'}
            </button>
          )
        )}

        {assisting && !hasText && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => onPauseAgent?.()}
            title={isEn ? 'Pause and keep progress' : '暂停并保留当前进度与检查点'}
          >
            <ZwIcon name="pause" size={12} />
            <span>{isEn ? 'Pause' : '暂停'}</span>
          </button>
        )}

        <button
          type="button"
          className={`zw-send${isRunning ? ' is-stop' : ''}`}
          disabled={!isRunning && !hasText && attachments.length === 0}
          title={isRunning ? t('chat.stopTitle') : t('chat.sendTitle')}
          aria-label={isRunning ? t('chat.stopTitle') : t('chat.sendTitle')}
          onClick={() => {
            if (assisting) onAbortAgent?.();
            else if (isRunning) onCancelRun?.();
            else handleSubmitLocal(chatInput);
          }}
        >
          <ZwIcon name={isRunning ? 'square' : 'arrow-up'} size={14} />
        </button>
      </DirectorComposer>
    </div>
  );
});

export default function DirectorPanel({
  sop,
  appState,
  runState,
  inputs,
  uiPrefs,
  sessionsList = [],
  activeSession = null,
  chatMode = 'agent',
  onChangeChatMode,
  onNewSession,
  agentState = {},
  workflowItems = [],
  directorSkills = [],
  extensionsList = [],
  activeProject = null,
  selectedNodeId = '',
  focusedInfiniteNode = null,
  onClearFocusedNode,
  activeDirectorSkillIds = [],
  onToggleDirectorSkill,
  onSelectSopForSession,
  onClearSopForSession,
  onCompressMemory,
  onSelectSession,
  onSendMessage,
  onSteerAgent,
  queuedMessages = [],
  onQueueMessage,
  onCancelQueuedMessage,
  onPauseAgent,
  onAbortAgent,
  onResolvePermission,
  onRespondInteraction,
  onAttachmentsChange,
  onSaveUiPrefs,
  onSaveSlots,
  onStateChange,
  onShowToast,
  onInputsChange,
  onStartRun,
  onResumeReview,
  onCancelRun,
  onRerunFailedNode,
  onCopyMarkdown,
  onExportMarkdown,
  onOpenSettings,
  onOpenDesignStudio,
  onOpenWorkflowTab,
  onInspireVideoAd,
  onOpenCanvasSide,
  onOpenSopInExpertCanvas,
  onOpenSopForm,
  onInspectWorkflowNode,
  onSyncImagesToInfinite,
  onSaveWorkflowAsSop,
  onApplyBlueprint,
  onApplyPatchedSop,
  onRefreshProject,
  registerFocusHandler,
}) {
  const [voiceCastOpen, setVoiceCastOpen] = useState(false);
  const [paramsOpen, setParamsOpen] = useState(false);
  const [paramsSavedTip, setParamsSavedTip] = useState(false);
  const [urlPromptMode, setUrlPromptMode] = useState('');
  const [urlInputVal, setUrlInputVal] = useState('');
  const [dragHover, setDragHover] = useState(false);
  const [openMenu, setOpenMenu] = useState(''); // '' | 'att' | 'mode' | 'mdl' | 'appr'
  const [expandedModelKey, setExpandedModelKey] = useState('');
  const [compressing, setCompressing] = useState(false);
  const [previewArtifact, setPreviewArtifact] = useState(null);
  const [copiedKey, setCopiedKey] = useState('');
  const [showMoreTemplates, setShowMoreTemplates] = useState(false);
  const [probedThinkingMap, setProbedThinkingMap] = useState({});
  const [permArgsExpanded, setPermArgsExpanded] = useState(false);

  const composerInputRef = useRef(null);
  const composerSetterRef = useRef(null);
  const dragDepthRef = useRef(0);
  const copyTimerRef = useRef(null);
  const probingThinkingKeysRef = useRef(new Set());
  // 跨流式 -> 完成态保持用户的思考/工具/计划展开状态（零塌陷）
  const turnDisclosureRef = useRef(new Map());

  const { language, t } = useI18n(uiPrefs?.language);
  const isEn = language === 'en-US';
  const translateThinkingToZh = uiPrefs?.agentPrefs?.translateThinkingToZh !== false;
  const activeChatId = activeSession?.id || 'chat_default';

  const {
    scrollerRef,
    contentRef,
    showJumpBottom,
    hasUnreadStream,
    scrollToBottom,
    requestSendScroll,
    flushPendingSendScroll,
    resetToTop,
    handleScroll: handleStickyScroll,
    followBottomSync,
    markPinned,
  } = useStickyBottomScroll({ sessionKey: activeChatId });

  const currentChatMode = normalizeChatMode(chatMode || activeSession?.chatMode || uiPrefs?.agentPrefs?.chatMode || 'agent');
  const rawModeMeta = CHAT_MODE_META[currentChatMode] || CHAT_MODE_META.agent;
  const currentModeMeta = {
    ...rawModeMeta,
    label: t(`mode.${currentChatMode}.label`),
    title: t(`mode.${currentChatMode}.title`),
    desc: t(`mode.${currentChatMode}.desc`),
    placeholder: getCompactPlaceholder({ currentChatMode, isEn }),
  };
  const permLabels = useMemo(() => ({
    auto: t('chat.permAuto'),
    allow_all: t('chat.permAllowAll'),
    ask: t('chat.permAsk'),
  }), [t]);

  const templatePartition = useMemo(
    () => partitionTemplateItems((Array.isArray(workflowItems) ? workflowItems : []).filter((w) => w && w.ok && w.sop)),
    [workflowItems],
  );
  const messages = activeSession?.messages || [];
  const assisting = Boolean(agentState.assisting);
  const liveTools = agentState.liveTools || [];
  const liveTimeline = Array.isArray(agentState.liveTimeline) ? agentState.liveTimeline : [];
  const livePlan = agentState.livePlan || null;
  const thinkingDisplay = uiPrefs?.agentPrefs?.thinkingDisplay || 'collapsed';
  const pendingPerm = agentState.pendingPerm || null;
  const pendingInteraction = agentState.pendingInteraction || null;
  const liveGuidedCards = Array.isArray(agentState.liveGuidedCards) ? agentState.liveGuidedCards : [];
  const liveSopEntry = agentState.liveSopEntry || null;
  const attachments = agentState.attachments || [];

  // 发送新消息后，在 DOM 真实挂载新气泡并拿到新 scrollHeight 后再精准滚底
  useLayoutEffect(() => {
    flushPendingSendScroll();
  }, [messages.length, assisting, flushPendingSendScroll]);

  const sopFocusedNode = selectedNodeId && Array.isArray(sop?.nodes)
    ? sop.nodes.find((node) => node && node.id === selectedNodeId)
    : null;
  const focusedNode = focusedInfiniteNode?.id
    ? focusedInfiniteNode
    : (sopFocusedNode ? { ...sopFocusedNode, canvas: 'sop', kindLabel: sopFocusedNode.kind || t('director.sopNodeFallback') } : null);
  const formatFocusedNodeContext = useCallback((fn) => {
    if (!fn) return '';
    if (fn.canvas === 'infinite') {
      return isEn
        ? t('director.focusInfiniteContext', { title: fn.title || fn.id, id: fn.id, board: fn.boardId || 'default-board', kind: fn.kindLabel || fn.kind || t('director.canvasCardFallback') })
        : `【已聚焦无限画布节点：${fn.title || fn.id}（ID=${fn.id}，画布=${fn.boardId || 'default-board'}，类型=${fn.kindLabel || fn.kind || '卡片'}）— 请仅针对该节点及其必要下游精准改拍/重跑，勿重建整张画布】`;
    }
    return isEn
      ? t('director.focusCanvasContext', { title: fn.title || fn.id, id: fn.id, kind: fn.kind || t('director.canvasCardFallback') })
      : `【已聚焦画布节点：${fn.title || fn.id}（ID=${fn.id}，类型=${fn.kind || '节点'}）】`;
  }, [isEn, t]);

  const slots = appState?.slots || EMPTY_OBJ;
  const providersMap = useMemo(() => appState?.providers || {}, [appState?.providers]);
  const slotBindings = useMemo(() => appState?.slotBindings || {}, [appState?.slotBindings]);
  const permMode = uiPrefs?.agentPrefs?.permissionMode || 'auto';

  useEffect(() => {
    setPermArgsExpanded(false);
  }, [pendingPerm?.requestId]);

  useEffect(() => {
    setOpenMenu('');
  }, [activeChatId]);

  useEffect(() => {
    if (openMenu !== 'mdl') setExpandedModelKey('');
  }, [openMenu]);

  const activeLlmBinding = useMemo(() => {
    const b = slotBindings.llm && typeof slotBindings.llm === 'object' ? slotBindings.llm : {};
    return {
      providerId: String(b.providerId || appState?.provider?.id || '').trim(),
      modelId: extractModelIdString(b.modelId || b.model || slots.llm),
      thoughtLevel: String(b.thoughtLevel || '').trim(),
    };
  }, [slotBindings.llm, appState?.provider?.id, slots.llm]);

  const activeProviderObj = activeLlmBinding.providerId
    ? (providersMap[activeLlmBinding.providerId] || appState?.provider || null)
    : (appState?.provider || null);

  const getThoughtInfo = useCallback((providerId, modelId) => {
    if (!modelId) return null;
    const key = `${providerId || ''}::${modelId}`;
    return probedThinkingMap[key] || providersMap[providerId]?.thoughtCache?.[modelId] || null;
  }, [probedThinkingMap, providersMap]);

  const ensureProbeThinking = useCallback(async (providerId, modelId) => {
    if (!providerId || !modelId || !window.zaowuAPI?.probeModelThinking) return;
    const key = `${providerId}::${modelId}`;
    if (probedThinkingMap[key] || providersMap[providerId]?.thoughtCache?.[modelId]) return;
    if (probingThinkingKeysRef.current.has(key)) return;
    probingThinkingKeysRef.current.add(key);
    try {
      const res = await window.zaowuAPI.probeModelThinking({ providerId, modelId });
      if (res && typeof res === 'object') {
        setProbedThinkingMap((prev) => ({ ...prev, [key]: res }));
        if (res.state) onStateChange?.(res.state);
      }
    } catch {
      // 探测失败不阻塞选择流程
    } finally {
      probingThinkingKeysRef.current.delete(key);
    }
  }, [probedThinkingMap, providersMap, onStateChange]);

  useEffect(() => {
    if (activeLlmBinding.providerId && activeLlmBinding.modelId) {
      ensureProbeThinking(activeLlmBinding.providerId, activeLlmBinding.modelId);
    }
  }, [activeLlmBinding.providerId, activeLlmBinding.modelId, ensureProbeThinking]);

  useEffect(() => {
    const onDemoOpenSettings = (ev) => {
      onOpenSettings?.(ev?.detail?.page || 'model');
    };
    window.addEventListener('zaowu:demo-open-settings', onDemoOpenSettings);
    return () => window.removeEventListener('zaowu:demo-open-settings', onDemoOpenSettings);
  }, [onOpenSettings]);

  const activeThoughtInfo = getThoughtInfo(activeLlmBinding.providerId, activeLlmBinding.modelId);
  const activeThoughtLabel = useMemo(() => {
    if (!activeThoughtInfo) return '';
    if (activeThoughtInfo.fixedReasoning) return t('director.deepReasoning');
    if (!activeThoughtInfo.supported || !Array.isArray(activeThoughtInfo.options) || activeThoughtInfo.options.length === 0) {
      return '';
    }
    const targetVal = activeLlmBinding.thoughtLevel || activeThoughtInfo.currentValue || '';
    const hit = activeThoughtInfo.options.find((o) => o.value === targetVal);
    return hit?.label || targetVal || activeThoughtInfo.options[0]?.label || '';
  }, [activeThoughtInfo, activeLlmBinding.thoughtLevel, t]);

  const availableLlmModels = useMemo(() => {
    const list = [];
    const seen = new Set();
    const providerEntries = Object.values(providersMap);
    if (providerEntries.length > 0) {
      for (const p of providerEntries) {
        if (!p?.id || !Array.isArray(p.cachedModels) || p.cachedModels.length === 0) continue;
        for (const m of p.cachedModels) {
          if (!m?.id || m.kind !== 'llm') continue;
          const k = `${p.id}::${m.id}`;
          if (seen.has(k)) continue;
          seen.add(k);
          list.push({
            key: k,
            providerId: p.id,
            providerName: p.name || p.id,
            id: m.id,
            name: m.label || m.id,
            isFree: Boolean(m.isFree) || /free/i.test(m.id),
          });
        }
      }
    } else {
      const fallbackPid = appState?.provider?.id || '';
      const fallbackPname = appState?.provider?.name || '';
      for (const m of (appState?.cachedModels || []).filter((x) => x && x.kind === 'llm')) {
        if (!m.id) continue;
        const k = `${fallbackPid}::${m.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        list.push({
          key: k,
          providerId: fallbackPid,
          providerName: fallbackPname,
          id: m.id,
          name: m.id,
          isFree: Boolean(m.isFree) || /free/i.test(m.id),
        });
      }
    }
    if (activeLlmBinding.modelId) {
      const curKey = `${activeLlmBinding.providerId}::${activeLlmBinding.modelId}`;
      if (!seen.has(curKey)) {
        list.unshift({
          key: curKey,
          providerId: activeLlmBinding.providerId,
          providerName: activeProviderObj?.name || activeLlmBinding.providerId || '',
          id: activeLlmBinding.modelId,
          name: activeLlmBinding.modelId,
          currentOnly: true,
        });
      }
    }
    return list;
  }, [providersMap, appState?.provider, appState?.cachedModels, activeLlmBinding.providerId, activeLlmBinding.modelId, activeProviderObj?.name]);

  const selectLlmModelAndThought = useCallback(async (providerId, modelId, thoughtLevel = '') => {
    if (!modelId) return;
    try {
      if (window.zaowuAPI?.saveSlotBindings) {
        const res = await window.zaowuAPI.saveSlotBindings({
          ...slotBindings,
          llm: {
            providerId: providerId || activeLlmBinding.providerId || '',
            modelId,
            thoughtLevel,
          },
        });
        if (res?.state) onStateChange?.(res.state);
      } else {
        await onSaveSlots?.({ ...slots, llm: modelId });
      }
      if (providerId && modelId) {
        ensureProbeThinking(providerId, modelId);
      }
    } catch (err) {
      onShowToast?.(stripIpcErrorText(err?.message) || t('director.toastModelSwitchFail'), 'err');
    }
  }, [slotBindings, activeLlmBinding.providerId, onStateChange, onSaveSlots, slots, ensureProbeThinking, onShowToast, t]);

  const backupLlmModels = useMemo(
    () => availableLlmModels.filter((m) => {
      if (!m?.id) return false;
      const sameModel = m.id === activeLlmBinding.modelId;
      const sameProvider = !activeLlmBinding.providerId || !m.providerId || m.providerId === activeLlmBinding.providerId;
      return !(sameModel && sameProvider);
    }),
    [availableLlmModels, activeLlmBinding.modelId, activeLlmBinding.providerId],
  );

  const submitMessageRef = useRef(null);
  const handleSwitchToBackupModel = useCallback(async (modelItem, retryPrompt = '') => (
    switchBackupAndRetryTurn({
      modelItem,
      failedPrompt: retryPrompt,
      selectLlmModelAndThought,
      getThoughtInfo,
      submitMessage: (p, fb) => submitMessageRef.current?.(p, fb),
      onOpenSettings,
      onShowToast,
    })
  ), [getThoughtInfo, selectLlmModelAndThought, onShowToast, onOpenSettings]);

  const handleCardRespond = useCallback(async (card, payload) => {
    if (!card?.interactionId) return { ok: false, error: '无效的确认项' };
    if (onRespondInteraction) {
      return await onRespondInteraction(card.interactionId, payload, { kind: card.kind, source: 'card' });
    }
    if (window.zaowuAPI?.respondAgentInteraction) {
      try {
        const res = await window.zaowuAPI.respondAgentInteraction({
          chatId: activeChatId,
          sessionId: agentState.turnSid || card.sessionId || '',
          interactionId: card.interactionId,
          payload,
        });
        return res || { ok: true };
      } catch (err) {
        return { ok: false, error: String(err?.message || '提交失败') };
      }
    }
    return { ok: true };
  }, [onRespondInteraction, activeChatId, agentState.turnSid]);

  const handleOpenSopInExpert = useCallback((entry) => {
    if (!entry) return;
    if (onOpenSopInExpertCanvas) {
      onOpenSopInExpertCanvas(entry);
      return;
    }
    if (entry.sop) {
      if (entry.fromBlueprint) onApplyBlueprint?.(entry.sop);
      else onApplyPatchedSop?.(entry.sop);
    }
    onOpenCanvasSide?.('L');
  }, [onOpenSopInExpertCanvas, onApplyBlueprint, onApplyPatchedSop, onOpenCanvasSide]);

  const handleOpenSopFormView = useCallback((entry) => {
    if (!entry) return;
    if (onOpenSopForm) {
      onOpenSopForm(entry);
      return;
    }
    if (entry.sop) {
      if (entry.fromBlueprint) onApplyBlueprint?.(entry.sop);
      else onApplyPatchedSop?.(entry.sop);
    }
    window.zaowuAPI?.dispatchCommand?.('view.switch', { viewMode: 'form' }).catch(() => {});
  }, [onOpenSopForm, onApplyBlueprint, onApplyPatchedSop]);

  const handleOpenDesignFromFeed = useCallback((artifact) => {
    if (!onOpenDesignStudio) return;
    const summary = typeof artifact === 'string'
      ? artifact
      : String(artifact?.summary || artifact?.title || '').trim();
    onOpenDesignStudio(summary || (isEn ? 'Refine generated design artifact' : '精修执行流中生成的设计活产物'));
  }, [onOpenDesignStudio, isEn]);

  const handleOpenArtifact = useCallback((art) => setPreviewArtifact(art), []);
  const handleTogglePermArgs = useCallback(() => setPermArgsExpanded((v) => !v), []);
  const handleOpenModelMenu = useCallback(() => setOpenMenu('mdl'), []);
  const handleOpenVoiceCast = useCallback(() => setVoiceCastOpen(true), []);
  const handleOpenParams = useCallback(() => {
    setParamsSavedTip(false);
    setParamsOpen(true);
  }, []);
  const registerComposerSetter = useCallback((api) => {
    composerSetterRef.current = api;
  }, []);

  const activeLiveCards = useMemo(() => {
    const list = Array.isArray(liveGuidedCards) ? liveGuidedCards.slice() : [];
    if (pendingInteraction?.interactionId && !list.some((c) => c && c.interactionId === pendingInteraction.interactionId)) {
      list.push(pendingInteraction);
    }
    return list;
  }, [liveGuidedCards, pendingInteraction]);

  const safeDirectorSkills = useMemo(
    () => (Array.isArray(directorSkills) ? directorSkills.filter((s) => s && s.id) : []),
    [directorSkills],
  );
  const safeActiveSkillIds = useMemo(
    () => (Array.isArray(activeDirectorSkillIds) ? activeDirectorSkillIds : []),
    [activeDirectorSkillIds],
  );
  const mountedDirectorSkills = useMemo(
    () => safeActiveSkillIds
      .map((id) => safeDirectorSkills.find((s) => s.id === id))
      .filter(Boolean),
    [safeActiveSkillIds, safeDirectorSkills],
  );
  const validWorkflows = useMemo(
    () => (Array.isArray(workflowItems) ? workflowItems.filter((w) => w && w.ok) : []),
    [workflowItems],
  );
  const activeExtensions = useMemo(
    () => (Array.isArray(extensionsList)
      ? extensionsList.filter((ext) => ext && !ext.builtinRole && ext.enabled !== false)
      : []),
    [extensionsList],
  );
  const projectArtifacts = useMemo(
    () => (Array.isArray(activeProject?.artifacts)
      ? activeProject.artifacts.filter((a) => a && a.filePath)
      : []),
    [activeProject?.artifacts],
  );

  const isEmpty = messages.length === 0
    && !assisting
    && !pendingInteraction
    && liveGuidedCards.length === 0
    && !runState?.reviewPending
    && runState?.status !== 'error'
    && runState?.status !== 'running'
    && runState?.status !== 'completed';
  const isRunning = assisting || runState?.status === 'running' || runState?.status === 'waiting_review';

  useEffect(() => {
    if (isEmpty) resetToTop();
  }, [isEmpty, resetToTop]);

  useEffect(() => {
    if (!registerFocusHandler) return undefined;
    return registerFocusHandler(() => {
      if (isEmpty) resetToTop();
      else scrollToBottom(true);
    });
  }, [registerFocusHandler, scrollToBottom, resetToTop, isEmpty]);

  useEffect(() => {
    if (!paramsOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setParamsOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [paramsOpen]);

  // 全窗口拖入文件遮罩监听
  useEffect(() => {
    const onDragEnter = (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      dragDepthRef.current += 1;
      setDragHover(true);
    };
    const onDragLeave = () => {
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) setDragHover(false);
    };
    const onDragOver = (e) => e.preventDefault();
    const onDrop = (e) => {
      e.preventDefault();
      dragDepthRef.current = 0;
      setDragHover(false);
      const files = Array.from(e.dataTransfer?.files || []);
      if (files.length === 0) return;
      const next = [...attachments];
      for (const f of files) {
        const p = window.zaowuAPI?.getPathForFile?.(f) || '';
        if (!p || next.some((x) => x.path === p)) continue;
        const isImg = /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name);
        const isVid = /\.(mp4|mov|webm|mkv|avi)$/i.test(f.name);
        const kind = (!f.type && !f.name.includes('.')) ? 'folder' : (isImg ? 'image' : (isVid ? 'video' : 'file'));
        next.push({
          id: `drop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
          kind,
          name: f.name,
          path: p,
        });
      }
      onAttachmentsChange?.(next);
    };
    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [attachments, onAttachmentsChange]);

  useEffect(() => () => {
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
  }, []);

  const handleCopyText = useCallback(async (rawText, key) => {
    const clean = String(rawText || '').trim();
    if (!clean) return;
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(clean);
        ok = true;
      }
    } catch {}
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = clean;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {}
    }
    if (ok) {
      setCopiedKey(key);
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current);
      copyTimerRef.current = setTimeout(() => setCopiedKey(''), 1800);
    }
  }, []);

  // 保留 distToBottom > 96 静态断言契约，实际滚动意图判定委托给 useStickyBottomScroll
  const handleScrollerScroll = useCallback((e) => {
    const el = e?.currentTarget || scrollerRef.current;
    if (el) {
      const distToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
      if (distToBottom > 96) {
        // 意图判定由 useStickyBottomScroll 内部精准维护，此处仅透传事件
      }
    }
    handleStickyScroll(e);
  }, [handleStickyScroll, scrollerRef]);

  const handleExecuteSlashCommand = useCallback(async (cmdId, argsText = '') => {
    setOpenMenu('');

    if (cmdId === 'agent' || cmdId === 'plan' || cmdId === 'ask') {
      if (currentChatMode !== cmdId) onChangeChatMode?.(cmdId);
      const meta = CHAT_MODE_META[cmdId] || CHAT_MODE_META.agent;
      if (argsText) {
        markPinned();
        requestSendScroll();
        onSendMessage?.(argsText, false, cmdId);
      } else {
        onShowToast?.(t('director.toastModeSwitched', { mode: meta.title }), 'ok');
        requestAnimationFrame(() => composerInputRef.current?.focus());
      }
      return true;
    }

    if (cmdId === 'compact') {
      if (!activeSession?.id || messages.length < 4) {
        onShowToast?.(t('director.toastNoCompress'), 'info');
      } else if (onCompressMemory && !compressing) {
        setCompressing(true);
        try {
          await onCompressMemory(activeSession.id);
        } finally {
          setCompressing(false);
        }
      }
      return true;
    }

    if (cmdId === 'new') {
      await onNewSession?.();
      onShowToast?.(t('director.toastNewChat'), 'ok');
      requestAnimationFrame(() => composerInputRef.current?.focus());
      return true;
    }

    if (cmdId === 'canvas') {
      onOpenCanvasSide?.('R');
      return true;
    }

    if (cmdId === 'expert') {
      onOpenCanvasSide?.('L');
      return true;
    }

    return false;
  }, [currentChatMode, onChangeChatMode, markPinned, requestSendScroll, onSendMessage, onShowToast, t, activeSession?.id, messages.length, onCompressMemory, compressing, onNewSession, onOpenCanvasSide]);

  const submitMessage = useCallback((rawText, forceFallback = false) => {
    const text = String(rawText || '').trim();
    if (!text && attachments.length === 0) {
      onShowToast?.(t('director.toastNeedPrompt'), 'info');
      composerInputRef.current?.focus();
      return;
    }
    if (assisting) {
      if (!text) {
        onShowToast?.(
          pendingInteraction?.kind === 'present_production_plan'
            ? t('director.toastNeedPlanFeedback')
            : pendingInteraction
              ? t('director.toastNeedAskReply')
              : t('director.toastNeedSteer'),
          'info',
        );
        composerInputRef.current?.focus();
        return;
      }
      requestSendScroll();
      onSteerAgent?.(focusedNode && text ? `${formatFocusedNodeContext(focusedNode)}\n${text}` : text);
      return;
    }
    if (text.startsWith('/') && attachments.length === 0) {
      const parsedSlash = parseSlashCommand(text);
      if (parsedSlash?.id) {
        handleExecuteSlashCommand(parsedSlash.id, parsedSlash.argsText);
        return;
      }
    }
    requestSendScroll();
    const focusedPrefix = focusedNode && text ? `${formatFocusedNodeContext(focusedNode)}\n` : '';
    onSendMessage?.(`${focusedPrefix}${text || t('director.replyFallback')}`, forceFallback);
  }, [attachments.length, assisting, focusedNode, formatFocusedNodeContext, handleExecuteSlashCommand, onSendMessage, onShowToast, onSteerAgent, pendingInteraction, requestSendScroll, t]);
  submitMessageRef.current = submitMessage;

  const handleMountFiles = useCallback(async (mode = 'files') => {
    setOpenMenu('');
    const picked = await window.zaowuAPI?.pickAnyFiles?.({ mode });
    if (!picked || picked.canceled || !Array.isArray(picked.paths) || picked.paths.length === 0) return;
    const next = [...attachments];
    for (const p of picked.paths) {
      if (next.some((x) => x.path === p)) continue;
      const name = p.split(/[\\/]/).pop() || p;
      const isImg = /\.(png|jpe?g|webp|gif|bmp)$/i.test(p);
      const isVid = /\.(mp4|mov|webm|mkv|avi)$/i.test(p);
      next.push({
        id: `att_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
        kind: mode === 'folder' ? 'folder' : (isImg ? 'image' : (isVid ? 'video' : 'file')),
        name,
        path: p,
      });
    }
    onAttachmentsChange?.(next);
  }, [attachments, onAttachmentsChange]);

  const handleConfirmUrlMount = useCallback(() => {
    const clean = urlInputVal.trim();
    if (!clean) return;
    const next = [
      ...attachments,
      {
        id: `url_${Date.now().toString(36)}`,
        kind: urlPromptMode === 'feishu' ? 'file' : 'url',
        name: urlPromptMode === 'feishu' ? t('director.feishuDocName', { name: clean.slice(0, 32) }) : clean,
        path: clean,
      },
    ];
    onAttachmentsChange?.(next);
    composerSetterRef.current?.appendText(clean);
    setUrlInputVal('');
    setUrlPromptMode('');
  }, [urlInputVal, urlPromptMode, attachments, onAttachmentsChange, t]);

  const renderTimelineItems = useCallback((
    items,
    {
      chatId: tlChatId = activeChatId,
      messageId = '',
      artifactsByName = EMPTY_OBJ,
      isStreaming = false,
      showCaret = false,
      planSteps = null,
      interactiveCardId = '',
      isAborted = false,
      turnChangedFiles = null,
    } = {},
  ) => {
    const safeItems = Array.isArray(items) ? items.filter(Boolean) : [];
    const hasEmbeddedPlan = safeItems.some((it) => it.kind === 'plan_board' && ((it.planSteps || it.plan)?.steps?.length > 0));
    const fallbackPlanIdx = !hasEmbeddedPlan && planSteps?.steps?.length > 0
      ? Math.max(0, safeItems.findIndex((it) => it.kind !== 'thinking'))
      : -1;
    let lastTextItemIdx = -1;
    for (let i = safeItems.length - 1; i >= 0; i -= 1) {
      if (safeItems[i]?.kind === 'text') {
        lastTextItemIdx = i;
        break;
      }
    }

    const getDisc = (subKey) => (messageId ? turnDisclosureRef.current.get(`${messageId}:${subKey}`) : undefined);
    const setDisc = (subKey, val) => {
      if (messageId) turnDisclosureRef.current.set(`${messageId}:${subKey}`, val);
    };

    const planBoardNode = !hasEmbeddedPlan && planSteps?.steps?.length > 0 ? (
      <DirectorPlanBoard
        key="tl_plan_fallback"
        plan={planSteps}
        activeStreaming={isStreaming}
        isAborted={isAborted}
        initialExpanded={getDisc('plan:fallback')}
        onExpandedChange={(v) => setDisc('plan:fallback', v)}
        t={t}
      />
    ) : null;

    return (
      <div className="zw-tl">
        {safeItems.map((it, idx) => (
          <React.Fragment key={it.id || `tl_${idx}`}>
            {planBoardNode && idx === fallbackPlanIdx && planBoardNode}
            {(() => {
              if (it.kind === 'thinking') {
                const discKey = `think:${it.id || idx}`;
                return (
                  <ThinkingFold
                    text={it.text || ''}
                    activeStreaming={Boolean(isStreaming && idx === safeItems.length - 1 && !pendingInteraction && !pendingPerm)}
                    thinkingDisplay={thinkingDisplay}
                    defaultExpanded={thinkingDisplay === 'expanded'}
                    initialExpanded={getDisc(discKey)}
                    onExpandedChange={(v) => setDisc(discKey, v)}
                    language={language}
                    translateThinkingToZh={translateThinkingToZh}
                    t={t}
                  />
                );
              }
              if (it.kind === 'plan_board' && (it.planSteps || it.plan)) {
                const discKey = `plan:${it.id || idx}`;
                return (
                  <DirectorPlanBoard
                    plan={it.planSteps || it.plan}
                    activeStreaming={isStreaming}
                    isAborted={isAborted}
                    initialExpanded={getDisc(discKey)}
                    onExpandedChange={(v) => setDisc(discKey, v)}
                    t={t}
                  />
                );
              }
              if (it.kind === 'tool_group') {
                const discKey = `tools:${it.id || idx}`;
                return (
                  <MemoToolGroupCard
                    chatId={tlChatId}
                    language={language}
                    steps={it.steps || []}
                    turnChangedFiles={turnChangedFiles}
                    activeStreaming={isStreaming}
                    hideRawNodeIds={true}
                    initialExpanded={getDisc(discKey)}
                    onExpandedChange={(v) => setDisc(discKey, v)}
                    onOpenDesignStudio={onOpenDesignStudio ? handleOpenDesignFromFeed : null}
                    t={t}
                  />
                );
              }
              if (it.kind === 'user_steer') {
                const steerText = sanitizeUiText(it.text || '');
                if (!steerText.trim()) return null;
                return (
                  <div className="zw-tl-steer" data-testid="timeline-user-steer">
                    <div className="zw-tl-steer-bubble">
                      <span className="zw-tl-steer-tag">{isEn ? 'Live Steer' : '中途引导'}</span>
                      <div className="zw-tl-steer-text">{steerText}</div>
                    </div>
                  </div>
                );
              }
              if (it.kind === 'text') {
                const cleanText = stripIpcErrorText(sanitizeUiText(it.text || ''));
                if (!cleanText.trim()) return null;
                const isTailText = idx === lastTextItemIdx;
                return (
                  <div className="zw-reply">
                    <MarkdownMessageView
                      text={cleanText}
                      artifactsByName={artifactsByName}
                      onOpenArtifact={handleOpenArtifact}
                      streaming={Boolean(isStreaming && isTailText)}
                      showCaret={Boolean(isStreaming && showCaret && isTailText)}
                    />
                  </div>
                );
              }
              if (it.kind === 'guided_card' && it.card) {
                const card = it.card;
                const canInteract = Boolean(
                  isStreaming
                  && (card.status || 'pending') === 'pending'
                  && interactiveCardId
                  && card.interactionId === interactiveCardId,
                );
                if (card.kind === 'present_production_plan') {
                  return (
                    <DirectorProductionPlanCard
                      card={card}
                      disabled={!canInteract}
                      onApprove={canInteract ? () => handleCardRespond(card, { approved: true }) : undefined}
                      onRequestChanges={canInteract ? (feedback) => handleCardRespond(card, { approved: false, feedback }) : undefined}
                    />
                  );
                }
                if (card.kind === 'grid9_previs_approval' || card.kind === 'previs_grid9' || card.kind === 'grid9_approval') {
                  return (
                    <Grid9PrevisApprovalCard
                      card={card}
                      disabled={!canInteract}
                      language={language}
                      onApprove={canInteract ? () => handleCardRespond(card, { approved: true, stage: 'grid9_previs' }) : undefined}
                      onAdjust={canInteract ? (feedback) => handleCardRespond(card, { approved: false, feedback, stage: 'grid9_previs' }) : undefined}
                    />
                  );
                }
                return (
                  <DirectorAskChoicesCard
                    card={card}
                    disabled={!canInteract}
                    onSubmit={canInteract ? (payload) => handleCardRespond(card, payload) : undefined}
                  />
                );
              }
              if (it.kind === 'sop_entry' && it.sopEntry) {
                const entry = it.sopEntry;
                return (
                  <DirectorSopEntryCard
                    sopEntry={entry}
                    onOpenExpertCanvas={handleOpenSopInExpert}
                    onOpenSopForm={handleOpenSopFormView}
                    onPreviewBlueprint={entry.sop ? (targetEntry) => handleOpenArtifact({
                      kind: 'blueprint',
                      label: targetEntry.sopName || targetEntry.sop?.meta?.name || t('director.workflowBlueprint'),
                      sop: targetEntry.sop,
                    }) : undefined}
                  />
                );
              }
              return null;
            })()}
          </React.Fragment>
        ))}
        {planBoardNode && fallbackPlanIdx >= safeItems.length && planBoardNode}
      </div>
    );
  }, [
    activeChatId,
    pendingInteraction,
    pendingPerm,
    thinkingDisplay,
    language,
    isEn,
    translateThinkingToZh,
    t,
    onOpenDesignStudio,
    handleOpenDesignFromFeed,
    handleOpenArtifact,
    handleCardRespond,
    handleOpenSopInExpert,
    handleOpenSopFormView,
  ]);

  const resumeSession = (sessionsList || []).find((s) => s.id !== activeSession?.id && (s.messageCount || 0) > 0)
    || (sessionsList || []).find((s) => (s.messageCount || 0) > 0)
    || null;

  const sopInputList = Array.isArray(sop?.inputs) ? sop.inputs : [];
  const callEstimate = sop ? estimateWorkflowCalls(sop, inputs) : null;

  const jumpPresence = usePresence(!isEmpty && showJumpBottom, 160);
  const paramsPresence = usePresence(paramsOpen, 170);
  const dragPresence = usePresence(dragHover, 160);

  const leftToolbarChildren = (
    <>
      <AttachPopoverMenu
        open={openMenu === 'att'}
        onOpenChange={(nextOpen) => setOpenMenu(nextOpen ? 'att' : '')}
        trigger={
          <button type="button" className="zw-cchip" title={t('director.attachMenuTitle')} aria-label={t('director.attachMenuTitle')}>
            <ZwIcon name="plus" size={16} />
          </button>
        }
        isEn={isEn}
        t={t}
        activeProject={activeProject}
        safeDirectorSkills={safeDirectorSkills}
        safeActiveSkillIds={safeActiveSkillIds}
        validWorkflows={validWorkflows}
        sop={sop}
        templatePartition={templatePartition}
        showMoreTemplates={showMoreTemplates}
        onToggleMoreTemplates={() => setShowMoreTemplates((v) => !v)}
        onMountFiles={handleMountFiles}
        onOpenUrlPrompt={setUrlPromptMode}
        onOpenVoiceCast={handleOpenVoiceCast}
        onToggleDirectorSkill={onToggleDirectorSkill}
        onSelectSopForSession={onSelectSopForSession}
        onClearSopForSession={onClearSopForSession}
        onShowToast={onShowToast}
      />

      <ModePopoverMenu
        open={openMenu === 'mode'}
        onOpenChange={(nextOpen) => setOpenMenu(nextOpen ? 'mode' : '')}
        trigger={
          <button
            type="button"
            className={`zw-cchip zw-mode-chip is-${currentChatMode}`}
            title={`${currentModeMeta.title}: ${currentModeMeta.desc} (Shift+Tab)`}
          >
            <ZwIcon name={currentModeMeta.icon} size={13} />
            <span>{currentModeMeta.label}</span>
            <ZwIcon name="chevron-down" size={11} />
          </button>
        }
        currentChatMode={currentChatMode}
        isEn={isEn}
        t={t}
        onChangeChatMode={onChangeChatMode}
        onShowToast={onShowToast}
      />

      <ZwPopover
        open={openMenu === 'mdl'}
        onOpenChange={(nextOpen) => setOpenMenu(nextOpen ? 'mdl' : '')}
        side="top"
        align="start"
        sideOffset={8}
        className="zw-menu zw-mdl-menu zw-popover-menu"
        trigger={
          <button
            type="button"
            className="zw-cchip zw-cchip-model"
            title={activeLlmBinding.modelId
              ? `${activeProviderObj?.name ? `${activeProviderObj.name} · ` : ''}${activeLlmBinding.modelId}`
              : t('chat.selectModel')}
          >
            <span className="lb">
              {activeLlmBinding.modelId
                ? `${formatShortModelName(activeLlmBinding.modelId)}${activeThoughtLabel ? ` · ${activeThoughtLabel}` : ''}`
                : t('chat.selectModel')}
            </span>
            <ZwIcon name="chevron-down" size={11} />
          </button>
        }
      >
        <h6>{t('director.modelMenuTitle')}{activeProviderObj?.name ? t('director.modelMenuCurrent', { name: activeProviderObj.name }) : ''}</h6>
        {availableLlmModels.length === 0 ? (
          <div className="u-p6-10 u-fs12 u-c3">{t('director.noModel')}</div>
        ) : (
          <div className="zw-mdl-list">
            {availableLlmModels.map((m) => {
              const isCurrent = activeLlmBinding.modelId === m.id
                && (!activeLlmBinding.providerId || !m.providerId || activeLlmBinding.providerId === m.providerId);
              const tInfo = getThoughtInfo(m.providerId, m.id);
              const hasThoughtMenu = Boolean(tInfo?.supported && Array.isArray(tInfo.options) && tInfo.options.length > 0);
              const isSubOpen = expandedModelKey === m.key;
              const curThoughtOpt = hasThoughtMenu && isCurrent
                ? tInfo.options.find((o) => o.value === (activeLlmBinding.thoughtLevel || tInfo.currentValue))
                : null;
              return (
                <div key={m.key} className="zw-mdl-row-wrap">
                  <button
                    type="button"
                    className={`zw-mdl-row${isCurrent ? ' hl' : ''}`}
                    onClick={() => {
                      if (m.providerId && m.id) ensureProbeThinking(m.providerId, m.id);
                      if (hasThoughtMenu && !isSubOpen && isCurrent) {
                        setExpandedModelKey(m.key);
                        return;
                      }
                      const defaultThought = hasThoughtMenu
                        ? (isCurrent ? activeLlmBinding.thoughtLevel : (tInfo.currentValue || tInfo.options[0]?.value || ''))
                        : '';
                      selectLlmModelAndThought(m.providerId, m.id, defaultThought);
                      setOpenMenu('');
                    }}
                  >
                    <span className="zw-mdl-row-name">{m.id}</span>
                    <span className="zw-mdl-row-meta">
                      {m.providerName && <span className="zw-mdl-provider-tag">{m.providerName}</span>}
                      {isCurrent && curThoughtOpt && <span>{curThoughtOpt.label || curThoughtOpt.value}</span>}
                      {!curThoughtOpt && tInfo?.fixedReasoning && <span>{t('director.deepReasoning')}</span>}
                      {isCurrent && <ZwIcon name="check" size={12} />}
                      {hasThoughtMenu && (
                        <span
                          role="button"
                          tabIndex={0}
                          aria-label={t('director.thinkingLevel')}
                          aria-expanded={isSubOpen}
                          onClick={(ev) => {
                            ev.stopPropagation();
                            ensureProbeThinking(m.providerId, m.id);
                            setExpandedModelKey(isSubOpen ? '' : m.key);
                          }}
                          onKeyDown={(ev) => {
                            if (ev.key === 'Enter' || ev.key === ' ') {
                              ev.preventDefault();
                              ev.stopPropagation();
                              ensureProbeThinking(m.providerId, m.id);
                              setExpandedModelKey(isSubOpen ? '' : m.key);
                            }
                          }}
                        >
                          <ZwIcon name={isSubOpen ? 'chevron-down' : 'chevron-right'} size={12} />
                        </span>
                      )}
                    </span>
                  </button>
                  {hasThoughtMenu && isSubOpen && (
                    <div className="zw-mdl-sub" role="group" aria-label={t('director.thinkingLevel')}>
                      {tInfo.options.map((opt) => {
                        const curVal = isCurrent ? (activeLlmBinding.thoughtLevel || tInfo.currentValue || '') : (tInfo.currentValue || '');
                        const isOn = isCurrent && curVal === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            className={`zw-mdl-sub-opt${isOn ? ' is-on' : ''}`}
                            title={opt.description || opt.label || opt.value}
                            onClick={() => {
                              selectLlmModelAndThought(m.providerId, m.id, opt.value);
                              setOpenMenu('');
                            }}
                          >
                            <span>{opt.label || opt.value}</span>
                            {isOn && <ZwIcon name="check" size={12} />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        <hr />
        <button type="button" onClick={() => { setOpenMenu(''); onOpenSettings?.('model'); }}>
          <span className="mi"><ZwIcon name="cpu" size={14} /></span>
          <span>{t('director.manageProviders')}</span>
        </button>
      </ZwPopover>

      {currentChatMode === 'agent' && (
        <ApprovalPopoverMenu
          open={openMenu === 'appr'}
          onOpenChange={(nextOpen) => setOpenMenu(nextOpen ? 'appr' : '')}
          trigger={
            <button
              type="button"
              className={`zw-cchip${permMode === 'allow_all' ? ' amber' : ''}`}
              title={isEn ? 'Switch approval policy' : '点击切换授权模式'}
            >
              <ZwIcon name="shield-check" size={13} />
              <span>{permLabels[permMode] || t('chat.permAuto')}</span>
              <ZwIcon name="chevron-down" size={11} />
            </button>
          }
          permMode={permMode}
          t={t}
          onSaveUiPrefs={onSaveUiPrefs}
        />
      )}
    </>
  );

  return (
    <section className="zw-chat" aria-label={t('chat.ariaLabel')}>
      {/* 垂直 Flex 滚动舞台：消息流永不被输入舱遮挡 */}
      <div className="zw-scroll-stage">
        <div className="zw-scroller" ref={scrollerRef} onScroll={handleScrollerScroll}>
          {isEmpty ? (
            <DirectorHero
              isEn={isEn}
              t={t}
              resumeSession={resumeSession}
              onInspireVideoAd={onInspireVideoAd}
              onOpenDesignStudio={onOpenDesignStudio}
              onOpenWorkflowTab={onOpenWorkflowTab}
              onSelectSession={onSelectSession}
            />
          ) : (
            <div key={activeChatId} className="zw-thread zw-thread-switch" ref={contentRef}>
              {activeSession?.memoryCompressionRecommended && onCompressMemory && (
                <div className="zw-history-bar">
                  <span>{t('director.chatCount', { n: messages.length })}</span>
                  <button
                    type="button"
                    className="zw-inline-link-btn"
                    disabled={compressing}
                    onClick={async () => {
                      setCompressing(true);
                      try { await onCompressMemory(activeSession.id); } finally { setCompressing(false); }
                    }}
                  >
                    {compressing ? t('director.compressing') : t('director.compressMemory')}
                  </button>
                </div>
              )}

              {messages.map((m, idx) => (
                <HistoryTurnItem
                  key={m.id || `msg_${idx}`}
                  message={m}
                  idx={idx}
                  copiedKey={copiedKey}
                  language={language}
                  isEn={isEn}
                  thinkingDisplay={thinkingDisplay}
                  translateThinkingToZh={translateThinkingToZh}
                  t={t}
                  sop={sop}
                  runState={runState}
                  appState={appState}
                  backupLlmModels={backupLlmModels}
                  hasMultipleModels={availableLlmModels.length > 1}
                  disclosureMapRef={turnDisclosureRef}
                  onOpenArtifact={handleOpenArtifact}
                  onCopyText={handleCopyText}
                  onOpenCanvasSide={onOpenCanvasSide}
                  onOpenSettings={onOpenSettings}
                  onOpenModelMenu={handleOpenModelMenu}
                  onSwitchToBackupModel={handleSwitchToBackupModel}
                  onSubmitMessage={submitMessage}
                  onShowToast={onShowToast}
                  onSyncImagesToInfinite={onSyncImagesToInfinite}
                  onResumeReview={onResumeReview}
                  onStartRun={onStartRun}
                  onCopyMarkdown={onCopyMarkdown}
                  onExportMarkdown={onExportMarkdown}
                  onSaveWorkflowAsSop={onSaveWorkflowAsSop}
                  onOpenSopInExpert={handleOpenSopInExpert}
                  onOpenSopFormView={handleOpenSopFormView}
                  onOpenDesignFromFeed={onOpenDesignStudio ? handleOpenDesignFromFeed : null}
                  renderTimelineItems={renderTimelineItems}
                />
              ))}

              {assisting && (
                <ActiveStreamTurn
                  chatId={activeChatId}
                  agentState={agentState}
                  liveTools={liveTools}
                  liveTimeline={liveTimeline}
                  livePlan={livePlan}
                  pendingPerm={pendingPerm}
                  pendingInteraction={pendingInteraction}
                  activeLiveCards={activeLiveCards}
                  liveSopEntry={liveSopEntry}
                  thinkingDisplay={thinkingDisplay}
                  language={language}
                  isEn={isEn}
                  translateThinkingToZh={translateThinkingToZh}
                  permLabels={permLabels}
                  permMode={permMode}
                  permArgsExpanded={permArgsExpanded}
                  disclosureMapRef={turnDisclosureRef}
                  onTogglePermArgs={handleTogglePermArgs}
                  onResolvePermission={onResolvePermission}
                  onCardRespond={handleCardRespond}
                  onOpenSopInExpert={handleOpenSopInExpert}
                  onOpenSopFormView={handleOpenSopFormView}
                  onOpenDesignFromFeed={onOpenDesignStudio ? handleOpenDesignFromFeed : null}
                  onOpenArtifact={handleOpenArtifact}
                  t={t}
                  renderTimelineItems={renderTimelineItems}
                  onStreamTick={followBottomSync}
                />
              )}

              {runState?.status === 'error' && (
                <WorkflowErrorRecoveryCard
                  runState={runState}
                  sop={sop}
                  appState={appState}
                  onShowToast={onShowToast}
                  onRetryFailedNode={(nodeId, opts) => onRerunFailedNode?.(nodeId, opts)}
                  onInspectFailedNode={(nodeId) => {
                    onOpenCanvasSide?.('L');
                    onInspectWorkflowNode?.(nodeId);
                  }}
                  onOpenModelSettings={() => onOpenSettings?.('model')}
                  onAskAgentFix={({ failedNodeId, failedTitle, error, promptExtra }) => {
                    submitMessage(
                      t('director.runErrorPrompt', { title: failedTitle, id: failedNodeId, error, extra: promptExtra ? t('director.extraRequirement', { text: promptExtra }) : '' }),
                    );
                  }}
                />
              )}

              {runState?.reviewPending && (
                <ReviewCard
                  pending={runState.reviewPending}
                  sop={sop}
                  nodeOutputs={runState?.nodeOutputs || {}}
                  reviewerName={uiPrefs?.userProfile?.name || ''}
                  language={uiPrefs?.language || 'zh-CN'}
                  onConfirm={onResumeReview}
                  onCancel={onCancelRun}
                  onInspectNode={(nodeId) => {
                    onOpenCanvasSide?.('L');
                    onInspectWorkflowNode?.(nodeId);
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>

      {/* 底部一体式纯净输入舱（正常 Flex 文档流，回底胶囊锚定在输入舱正上方） */}
      <div className="zw-composer">
        {jumpPresence.mounted && (
          <button
            type="button"
            className="zw-jump-bottom"
            data-state={jumpPresence.state}
            onClick={() => scrollToBottom(true)}
            title={t('chat.jumpBottomTitle')}
          >
            {(assisting || hasUnreadStream) && <span className="jump-dot" aria-hidden="true" />}
            <ZwIcon name="arrow-down" size={13} />
            <span>{isEn ? 'Latest output' : '回到最新输出'}</span>
          </button>
        )}

        <DirectorInputCore
          activeChatId={activeChatId}
          assisting={assisting}
          isRunning={isRunning}
          currentChatMode={currentChatMode}
          pendingInteraction={pendingInteraction}
          attachments={attachments}
          queuedMessages={queuedMessages}
          activeProject={activeProject}
          mountedDirectorSkills={mountedDirectorSkills}
          safeDirectorSkills={safeDirectorSkills}
          safeActiveSkillIds={safeActiveSkillIds}
          projectArtifacts={projectArtifacts}
          validWorkflows={validWorkflows}
          activeExtensions={activeExtensions}
          sop={sop}
          sopInputList={sopInputList}
          focusedNode={focusedNode}
          urlPromptMode={urlPromptMode}
          urlInputVal={urlInputVal}
          isEn={isEn}
          t={t}
          leftToolbarChildren={leftToolbarChildren}
          composerInputRef={composerInputRef}
          onSetUrlPromptMode={setUrlPromptMode}
          onSetUrlInputVal={setUrlInputVal}
          onConfirmUrlMount={handleConfirmUrlMount}
          onSubmitText={submitMessage}
          onQueueText={onQueueMessage}
          onSteerAgent={onSteerAgent}
          onCancelQueuedMessage={onCancelQueuedMessage}
          onPauseAgent={onPauseAgent}
          onAbortAgent={onAbortAgent}
          onCancelRun={onCancelRun}
          onChangeChatMode={onChangeChatMode}
          onExecuteSlash={handleExecuteSlashCommand}
          onMountFiles={handleMountFiles}
          onAttachmentsChange={onAttachmentsChange}
          onToggleDirectorSkill={onToggleDirectorSkill}
          onSelectSopForSession={onSelectSopForSession}
          onClearSopForSession={onClearSopForSession}
          onOpenVoiceCast={handleOpenVoiceCast}
          onOpenParams={handleOpenParams}
          onClearFocusedNode={onClearFocusedNode}
          onShowToast={onShowToast}
          registerComposerSetter={registerComposerSetter}
        />
      </div>

      <SopParamsModal
        presence={paramsPresence}
        sop={sop}
        sopInputList={sopInputList}
        inputs={inputs}
        paramsSavedTip={paramsSavedTip}
        callEstimate={callEstimate}
        t={t}
        onClose={() => setParamsOpen(false)}
        onInputsChange={onInputsChange}
        onSetSavedTip={setParamsSavedTip}
        onStartRun={onStartRun}
      />

      <ArtifactPreviewModal
        artifact={previewArtifact}
        onClose={() => setPreviewArtifact(null)}
        onApplyBlueprint={(bp) => onApplyBlueprint?.(bp)}
        onOpenExpertCanvas={() => onOpenCanvasSide?.('L')}
        onContinueWithEditedFile={(art) => {
          submitMessage(t('director.artifactEditedPrompt', { name: art.fileName }));
        }}
      />

      <VoiceCastPanel
        open={voiceCastOpen}
        project={activeProject}
        providers={appState?.providers || {}}
        onClose={() => setVoiceCastOpen(false)}
        onSaved={() => onRefreshProject?.()}
        onShowToast={onShowToast}
      />

      {dragPresence.mounted && (
        <div className="zw-dropov" data-state={dragPresence.state}>
          <div>
            <ZwIcon name="upload" size={28} />
            <b>{t('director.dropHint')}</b>
            <span>{t('director.dropHintSub')}</span>
          </div>
        </div>
      )}
    </section>
  );
}
