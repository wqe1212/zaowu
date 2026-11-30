'use strict';
/**
 * 网页会员通道安全兼容空存根（Stub）：
 * 造物已彻底移除网页 Cookie 抓取、伪装登录窗口、Google Flow / Gemini Web / Sora Web 反代执行逻辑。
 * 保留安全无害的空导出签名，防止尚未升级的旧模块调用时崩溃。
 */

const WEB_STUDIO_URLS = {};
const WEB_SESSION_SPECS = [];

function parseWebSessionTarget() {
  return '';
}

function getWebSessionModels() {
  return [];
}

function setWebSessionCryptoCodec() {
  // 已废弃：不再保存任何网页 Cookie 凭据
}

function readWebSessionsStore() {
  return {};
}

function markWebSessionAuth() {
  return { ok: false, deprecated: true };
}

async function collectSessionCookiesForSpec() {
  return [];
}

async function inspectWebSessions() {
  return [];
}

async function openMemberWebStudio() {
  return {
    ok: false,
    deprecated: true,
    error: '网页 Cookie 反代通道已移除，请在「服务商」中选择官方 ACP 助手或填写正规 API Key。',
  };
}

function saveDownloadedImageBuffer() {
  return '';
}

async function runGeminiWebImageGen() {
  throw new Error('网页反代生图已移除，请在「服务商」中绑定正规 API 生图服务商。');
}

async function runGoogleFlowChromiumGen() {
  throw new Error('网页反代视频生成已移除，请在「服务商」中绑定正规 API 视频服务商。');
}

async function executeWebSessionMediaGen() {
  throw new Error('网页会员反代通道已移除，请在「服务商」中绑定正规 API 服务商。');
}

async function synthesizeBuiltInMemberMediaAsset() {
  throw new Error('内置网页反代媒体合成已移除，请使用正规 API 服务商或程序化动效引擎。');
}

module.exports = {
  WEB_STUDIO_URLS,
  WEB_SESSION_SPECS,
  parseWebSessionTarget,
  getWebSessionModels,
  setWebSessionCryptoCodec,
  readWebSessionsStore,
  markWebSessionAuth,
  collectSessionCookiesForSpec,
  inspectWebSessions,
  openMemberWebStudio,
  saveDownloadedImageBuffer,
  runGeminiWebImageGen,
  runGoogleFlowChromiumGen,
  executeWebSessionMediaGen,
  synthesizeBuiltInMemberMediaAsset,
};
