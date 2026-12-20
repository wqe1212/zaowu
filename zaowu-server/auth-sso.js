'use strict';
/**
 * 企业级 SSO 配置适配器（OIDC / 飞书 / 钉钉 / 企业微信）。
 * 仅从环境变量加载配置，公开列表不泄露任何密钥。
 */

function createSsoAdapter(env = process.env) {
  const providers = [];

  if (env.SSO_OIDC_ISSUER && env.SSO_OIDC_CLIENT_ID) {
    providers.push({
      id: 'oidc',
      name: env.SSO_OIDC_LABEL || '企业 OIDC 单点登录',
      issuer: String(env.SSO_OIDC_ISSUER).trim(),
      clientId: String(env.SSO_OIDC_CLIENT_ID).trim(),
      clientSecret: String(env.SSO_OIDC_CLIENT_SECRET || '').trim(),
      redirectUri: String(env.SSO_OIDC_REDIRECT_URI || '').trim(),
      roleClaim: String(env.SSO_OIDC_ROLE_CLAIM || 'zaowu_role').trim(),
    });
  }

  if (env.SSO_FEISHU_APP_ID) {
    providers.push({
      id: 'feishu',
      name: '飞书 SSO',
      authorizeUrl: 'https://open.feishu.cn/open-apis/authen/v1/authorize',
      appId: String(env.SSO_FEISHU_APP_ID).trim(),
      appSecret: String(env.SSO_FEISHU_APP_SECRET || '').trim(),
      redirectUri: String(env.SSO_FEISHU_REDIRECT_URI || '').trim(),
    });
  }

  if (env.SSO_DINGTALK_APP_KEY) {
    providers.push({
      id: 'dingtalk',
      name: '钉钉 SSO',
      authorizeUrl: 'https://login.dingtalk.com/oauth2/auth',
      appKey: String(env.SSO_DINGTALK_APP_KEY).trim(),
      appSecret: String(env.SSO_DINGTALK_APP_SECRET || '').trim(),
      redirectUri: String(env.SSO_DINGTALK_REDIRECT_URI || '').trim(),
    });
  }

  if (env.SSO_WECOM_CORP_ID && env.SSO_WECOM_AGENT_ID) {
    providers.push({
      id: 'wecom',
      name: '企业微信 SSO',
      authorizeUrl: 'https://open.weixin.qq.com/connect/oauth2/authorize',
      corpId: String(env.SSO_WECOM_CORP_ID).trim(),
      agentId: String(env.SSO_WECOM_AGENT_ID).trim(),
      secret: String(env.SSO_WECOM_SECRET || '').trim(),
      redirectUri: String(env.SSO_WECOM_REDIRECT_URI || '').trim(),
    });
  }

  function listPublicProviders() {
    return providers.map((p) => ({
      id: p.id,
      name: p.name,
      enabled: true,
      authorizeUrl: p.authorizeUrl || p.issuer || '',
      redirectUri: p.redirectUri || '',
    }));
  }

  function mapExternalRoleToRbac(rawRole = '') {
    const r = String(rawRole || '').trim().toLowerCase();
    if (['owner', 'admin', 'superadmin', 'director'].includes(r)) return 'owner';
    if (['editor', 'creator', 'writer', 'designer'].includes(r)) return 'editor';
    if (['reviewer', 'legal', 'auditor', 'approver'].includes(r)) return 'reviewer';
    return 'viewer';
  }

  function buildAuthorizeUrl(providerId, state = '') {
    const p = providers.find((item) => item.id === providerId);
    if (!p) return '';
    if (p.id === 'oidc') {
      const url = new URL(`${p.issuer.replace(/\/+$/, '')}/authorize`);
      url.searchParams.set('client_id', p.clientId);
      url.searchParams.set('redirect_uri', p.redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', 'openid profile email');
      if (state) url.searchParams.set('state', state);
      return url.toString();
    }
    if (p.id === 'feishu') {
      const url = new URL(p.authorizeUrl);
      url.searchParams.set('app_id', p.appId);
      url.searchParams.set('redirect_uri', p.redirectUri);
      if (state) url.searchParams.set('state', state);
      return url.toString();
    }
    if (p.id === 'dingtalk') {
      const url = new URL(p.authorizeUrl);
      url.searchParams.set('client_id', p.appKey);
      url.searchParams.set('redirect_uri', p.redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', 'openid');
      if (state) url.searchParams.set('state', state);
      return url.toString();
    }
    if (p.id === 'wecom') {
      const url = new URL(p.authorizeUrl);
      url.searchParams.set('appid', p.corpId);
      url.searchParams.set('agentid', p.agentId);
      url.searchParams.set('redirect_uri', p.redirectUri);
      url.searchParams.set('response_type', 'code');
      url.searchParams.set('scope', 'snsapi_base');
      if (state) url.searchParams.set('state', state);
      return url.toString();
    }
    return '';
  }

  return {
    listPublicProviders,
    mapExternalRoleToRbac,
    buildAuthorizeUrl,
  };
}

module.exports = { createSsoAdapter };
