import React, { useState } from 'react';
import { ZwIcon } from './Icons.jsx';
import {
  buildSanitizedDiagnosticsReport,
  copyDiagnosticsText,
  openFeedbackIssue,
} from '../utils/diagnostics.js';

export function cleanWorkflowErrorText(rawError = '') {
  return String(rawError || '')
    .replace(/Error invoking remote method '[^']+':\s*(?:Error:\s*)?/gi, '')
    .replace(/^Error:\s*/i, '')
    .trim();
}

export function isNoVideoModelError(rawError = '', failedNode = null, errorCode = '', errorCategory = '') {
  if (errorCode === 'NO_VIDEO_MODEL' || errorCategory === 'no_video_model') return true;
  const err = String(rawError || '');
  if (/NO_VIDEO_MODEL|未配置视频模型|缺少视频模型/i.test(err)) return true;
  if (failedNode?.kind === 'video' && /未配置|缺少.*模型/i.test(err)) return true;
  return false;
}

export function isAuthOrQuotaError(rawError = '', errorCode = '', errorCategory = '') {
  if (['AUTH_401', 'AUTH_403', 'QUOTA_EXCEEDED'].includes(String(errorCode || '').toUpperCase())) return true;
  if (['auth', 'quota'].includes(String(errorCategory || '').toLowerCase())) return true;
  return /401|403|鉴权|权限|余额|api[\s_-]?key|free-limit|Free usage limit|配额耗尽|额度用尽|quota|rate[\s_-]?limit/i.test(String(rawError || ''));
}

export function diagnoseWorkflowError(rawError = '', noVideoModel = false, errorCode = '', errorCategory = '') {
  const err = cleanWorkflowErrorText(rawError);
  if (noVideoModel || /NO_VIDEO_MODEL|未配置视频模型|缺少视频模型/i.test(err)) {
    return '无需外部视频模型，直接改用本机动态分镜预演引擎即可合成完整 1080P 有声 MP4 成片；也可跳过本步继续或前往绑定视频模型。';
  }
  if (isAuthOrQuotaError(err, errorCode, errorCategory)) {
    return '当前模型接口鉴权失败（401/403）或免费额度已用尽，已立即止损避免无效重试。请前往「模型与服务商」更换密钥或备用模型，或改用本机动态预演继续。';
  }
  if (errorCategory === 'network' || errorCode === 'NETWORK_ERROR' || /fetch failed|ECONNRESET|ETIMEDOUT|Timeout|超时|连接模型失败|断网|网络/i.test(err)) {
    return '远端模型网络连接中断或响应超时，上游节点产物均已保留。你可以一键重试失败节点、改本机动态预演继续，或跳过本步继续后续环节。';
  }
  if (/404|405|端点|路径不存在/i.test(err)) {
    return '当前 API 协议或请求路径不匹配，可在「模型与服务商」检查接口地址与协议设置，或先改用本机保底引擎继续。';
  }
  if (errorCategory === 'ffmpeg' || errorCode === 'FFMPEG_MISSING' || /FFmpeg/i.test(err)) {
    return '本机尚未就绪 FFmpeg 可执行文件，请在「常规与外观 -> FFmpeg 本地合成引擎」绑定路径后重试此步。';
  }
  return '该环节执行中断，前序已完成环节的成果已自动保留。你可以一键重试失败节点、改本机动态预演继续，或跳过此节点继续后续流程。';
}

export default function WorkflowErrorRecoveryCard({
  runState,
  sop,
  appState = null,
  onShowToast,
  embedded = false,
  onRetryFailedNode,
  onFallbackLocalFailedNode,
  onSkipFailedNode,
  onAskAgentFix,
  onInspectFailedNode,
  onOpenModelSettings,
}) {
  const [promptExtra, setPromptExtra] = useState('');
  if (!runState || runState.status !== 'error') return null;

  const failedNodeId = runState.failedNodeId
    || Object.entries(runState.nodeStates || {}).find(([, st]) => st === 'error')?.[0]
    || '';
  const failedNode = (sop?.nodes || []).find((n) => n.id === failedNodeId) || null;
  const failedTitle = failedNode?.title || failedNodeId || '当前工作流环节';
  const rawError = cleanWorkflowErrorText(
    runState.error
    || (failedNodeId ? runState.nodeErrors?.[failedNodeId] : '')
    || '节点执行遇到未知异常',
  );
  const errorCode = runState.errorCode || runState.code || (failedNodeId ? runState.nodeErrorCodes?.[failedNodeId] : '') || '';
  const errorCategory = runState.errorCategory || '';
  const noVideoModel = isNoVideoModelError(rawError, failedNode, errorCode, errorCategory);
  const authOrQuota = isAuthOrQuotaError(rawError, errorCode, errorCategory);
  const guidance = diagnoseWorkflowError(rawError, noVideoModel, errorCode, errorCategory);

  const canRetry = Boolean(failedNodeId && onRetryFailedNode);
  const canFallback = Boolean(failedNodeId && (onFallbackLocalFailedNode || onRetryFailedNode));
  const canSkip = Boolean(failedNodeId && (onSkipFailedNode || onRetryFailedNode));

  const triggerRetry = () => {
    if (!failedNodeId) return;
    onRetryFailedNode?.(failedNodeId, {
      forceLocal: false,
      skipVideoFallback: false,
      skipFailedNode: false,
      promptOverride: promptExtra,
    });
  };

  const triggerFallbackLocal = () => {
    if (!failedNodeId) return;
    if (onFallbackLocalFailedNode) {
      onFallbackLocalFailedNode(failedNodeId, { promptOverride: promptExtra });
      return;
    }
    onRetryFailedNode?.(failedNodeId, {
      forceLocal: true,
      skipVideoFallback: true,
      skipFailedNode: false,
      promptOverride: promptExtra,
    });
  };

  const triggerSkip = () => {
    if (!failedNodeId) return;
    if (onSkipFailedNode) {
      onSkipFailedNode(failedNodeId);
      return;
    }
    onRetryFailedNode?.(failedNodeId, {
      skipFailedNode: true,
      forceLocal: false,
    });
  };

  return (
    <div
      className={`zw-err-card zw-msg-enter${embedded ? ' is-embedded' : ''}`}
      role="alert"
      aria-label="工作流异常诊断与恢复卡"
    >
      <div className="zw-err-card-h">
        <span className="zw-err-ic">
          <ZwIcon name={noVideoModel ? 'clapperboard' : 'triangle-alert'} size={16} />
        </span>
        <div className="u-minw0 u-f1">
          <div className="u-flex u-ac u-g6 u-wrap">
            <b>
              {noVideoModel
                ? `环节「${failedTitle}」未绑定视频模型 · 可直接本机预演出片`
                : authOrQuota
                  ? `环节「${failedTitle}」模型鉴权或额度受限 · 已快速止损`
                  : `环节「${failedTitle}」执行中断 · 可无损恢复继续`}
            </b>
            {errorCode && <span className="zw-badge err zw-mono">{errorCode}</span>}
          </div>
          <div className="u-fs12 u-c2 u-mt2 u-lh15">
            {guidance}
          </div>
        </div>
        {failedNodeId && onInspectFailedNode && (
          <button
            type="button"
            className="zw-btn sm ghost"
            onClick={() => onInspectFailedNode(failedNodeId)}
          >
            <ZwIcon name="zw-expert" size={13} />
            <span>查看环节</span>
          </button>
        )}
      </div>

      {!noVideoModel && <div className="zw-err-detail zw-mono">{rawError}</div>}

      {!noVideoModel && (
        <div>
          <label className="u-block u-fs12 u-c3 u-mb4">
            补充提示词 / 修改要求（可选 · 仅注入本步重试）
          </label>
          <input
            type="text"
            className="zw-inp"
            value={promptExtra}
            onChange={(e) => setPromptExtra(e.target.value)}
            placeholder="例如：把整体成片扩展到 60 秒，精简镜头说明并加快节奏..."
          />
        </div>
      )}

      <div className="zw-err-acts">
        {noVideoModel ? (
          <>
            {canFallback && (
              <button type="button" className="zw-btn sm pri" onClick={triggerFallbackLocal}>
                <ZwIcon name="clapperboard" size={13} />
                <span>改本机动态预演继续</span>
              </button>
            )}
            {canRetry && (
              <button type="button" className="zw-btn sm" onClick={triggerRetry}>
                <ZwIcon name="refresh-cw" size={13} />
                <span>一键重试失败节点</span>
              </button>
            )}
            {canSkip && (
              <button type="button" className="zw-btn sm" onClick={triggerSkip}>
                <ZwIcon name="arrow-right" size={13} />
                <span>跳过继续</span>
              </button>
            )}
            {onOpenModelSettings && (
              <button type="button" className="zw-btn sm ghost" onClick={onOpenModelSettings}>
                <ZwIcon name="cpu" size={13} />
                <span>前往模型与服务商</span>
              </button>
            )}
          </>
        ) : (
          <>
            {authOrQuota && onOpenModelSettings && (
              <button type="button" className="zw-btn sm pri" onClick={onOpenModelSettings}>
                <ZwIcon name="cpu" size={13} />
                <span>前往模型与服务商</span>
              </button>
            )}
            {canRetry && (
              <button type="button" className={`zw-btn sm${authOrQuota ? '' : ' pri'}`} onClick={triggerRetry}>
                <ZwIcon name="refresh-cw" size={13} />
                <span>一键重试失败节点</span>
              </button>
            )}
            {canFallback && (
              <button type="button" className="zw-btn sm" onClick={triggerFallbackLocal}>
                <ZwIcon name="clapperboard" size={13} />
                <span>改本机动态预演继续</span>
              </button>
            )}
            {canSkip && (
              <button type="button" className="zw-btn sm" onClick={triggerSkip}>
                <ZwIcon name="arrow-right" size={13} />
                <span>跳过继续</span>
              </button>
            )}
            {!authOrQuota && onOpenModelSettings && (
              <button type="button" className="zw-btn sm ghost" onClick={onOpenModelSettings}>
                <ZwIcon name="cpu" size={13} />
                <span>前往模型与服务商</span>
              </button>
            )}
            {onAskAgentFix && (
              <button
                type="button"
                className="zw-btn sm ghost"
                onClick={() => onAskAgentFix({ failedNodeId, failedTitle, error: rawError, promptExtra })}
              >
                <ZwIcon name="sparkles" size={13} />
                <span>让造物 Agent 自动排查修复</span>
              </button>
            )}
          </>
        )}
        <button
          type="button"
          className="zw-btn sm ghost"
          data-testid="workflow-error-copy-diag"
          onClick={async () => {
            const diag = buildSanitizedDiagnosticsReport({
              appState,
              area: 'workflow',
              errorText: rawError,
              extra: failedNodeId ? { nodeId: failedNodeId, nodeTitle: failedTitle } : {},
            });
            const ok = await copyDiagnosticsText(diag);
            onShowToast?.(ok ? '已复制脱敏诊断摘要，可随时粘贴反馈' : '复制失败，请检查剪贴板权限', ok ? 'ok' : 'err');
          }}
        >
          <ZwIcon name="copy" size={13} />
          <span>复制诊断</span>
        </button>
        <button
          type="button"
          className="zw-btn sm ghost"
          data-testid="workflow-error-feedback"
          onClick={async () => {
            const res = await openFeedbackIssue({
              appState,
              area: 'workflow',
              errorText: rawError,
              kind: 'bug',
              extra: failedNodeId ? { nodeId: failedNodeId, nodeTitle: failedTitle } : {},
            });
            onShowToast?.(res.ok ? '已打开反馈页（已预填版本与脱敏错误）' : '无法打开浏览器，请先复制诊断摘要反馈', res.ok ? 'ok' : 'warn');
          }}
        >
          <ZwIcon name="message-square-plus" size={13} />
          <span>反馈问题</span>
        </button>
      </div>
    </div>
  );
}
