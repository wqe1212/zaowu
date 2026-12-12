'use strict';
/**
 * v0.0.8 真实大模型验真脚本（Electron 主进程运行）：
 *   npx electron scripts/verify-llm-e2e.cjs
 * 从造物加密配置解密当前 LLM 槽位，真实调用 /chat/completions，打印模型与延迟。
 * 全程不打印 API Key。
 */
const { app, safeStorage } = require('electron');
const path = require('path');
const configStore = require('../electron/services/config-store.cjs');
const llmClient = require('../electron/services/llm-client.cjs');

const APP_USER_DATA_DIR = path.join(process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming'), '造物 ZaoWu');
try { app.setPath('userData', APP_USER_DATA_DIR); } catch {}

app.on('window-all-closed', () => {});

function fail(message) {
  console.error(`[FAIL] ${message}`);
  app.exit(1);
}

app.whenReady().then(async () => {
  const userDataDir = APP_USER_DATA_DIR;
  const cfgPath = path.join(userDataDir, 'zaowu-config.json');
  const codec = {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    decrypt: (cipherB64) => safeStorage.decryptString(Buffer.from(String(cipherB64 || ''), 'base64')),
    encrypt: (plain) => safeStorage.encryptString(String(plain)).toString('base64'),
  };
  if (!codec.isAvailable()) fail('系统密钥环不可用，无法解密已保存的 Key。');
  const rt = configStore.resolveProviderRuntimeConfig(cfgPath, { slot: 'llm', codec, userDataDir });
  if (!rt.providerId || !rt.modelId) fail('LLM 槽位未配置。');
  console.log(`[INFO] provider=${rt.providerName || rt.providerId} model=${rt.modelId}`);
  console.log(`[INFO] baseUrl=${String(rt.baseUrl || '').replace(/\/v1\/?$/, '/v1')} key=${rt.apiKey ? '已配置（脚本不输出密钥）' : '未配置'}`);
  if (!rt.apiKey) fail('LLM API Key 未解密成功。');
  const startedAt = Date.now();
  try {
    const res = await llmClient.callChatCompletion({
      baseUrl: rt.baseUrl,
      apiKey: rt.apiKey,
      model: rt.modelId,
      apiProtocol: rt.apiProtocol || 'auto',
      customChatPath: rt.customChatPath || '',
      customHeaders: rt.customHeaders || '',
      systemPrompt: '你是一个连通性测试助手，只回复两个字符：OK',
      userPrompt: '请回复 OK',
      sessionKey: 'v008-llm-verify',
      expectJson: false,
      maxTokens: 16,
    });
    const content = String(res?.content || '').trim();
    if (!content) fail('模型返回为空。');
    console.log(`[OK] model=${rt.modelId} latency=${Date.now() - startedAt}ms reply=${content.slice(0, 40)} protocol=${res.protocolUsed || rt.apiProtocol || 'auto'}`);
    app.exit(0);
  } catch (err) {
    fail(`${err?.name || 'Error'}: ${String(err?.message || err).slice(0, 400)}`);
  }
}).catch((err) => fail(String(err?.message || err)));
