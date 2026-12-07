'use strict';
/**
 * 统一的人话失败卡：把 HTTP / 网络错误翻译成「渠道域名 + 状态码 + 下一步动作」。
 * 渲染层与主进程共用，禁止只把原始 HTTP 400 或堆栈直接丢给创作者。
 */

function pickMessage(input) {
  if (!input) return '';
  if (typeof input === 'string') return input;
  if (input instanceof Error) return input.message || String(input);
  return String(input.message || input.error || input.reason || input.rawMessage || '');
}

function pickStatus(input) {
  if (!input || typeof input !== 'object') return 0;
  const direct = Number(input.status || input.statusCode || input.httpStatus);
  if (Number.isFinite(direct) && direct > 0) return direct;
  const msg = pickMessage(input);
  const m = msg.match(/\b(4\d{2}|5\d{2})\b/);
  return m ? Number(m[1]) : 0;
}

function pickChannel(input, message) {
  if (input && typeof input === 'object') {
    const baseUrl = String(input.baseUrl || '').trim();
    if (baseUrl) {
      try { return new URL(baseUrl).host; } catch { return baseUrl.replace(/^https?:\/\//i, '').split('/')[0]; }
    }
    const explicit = String(input.providerName || input.channel || '').trim();
    if (explicit) return explicit;
  }
  const m = String(message || '').match(/https?:\/\/([^\s/?#]+)/i);
  return m ? m[1] : '当前模型渠道';
}

function explainError(input) {
  const message = pickMessage(input);
  const lower = message.toLowerCase();
  const status = pickStatus(input);
  const channel = pickChannel(input, message);
  const model = input && typeof input === 'object' ? String(input.model || '') : '';

  let category = 'unknown';
  let title = '这次调用没有完成';
  let summary = '模型渠道返回了未识别的错误。';
  let nextActions = ['打开「设置 → 模型中心」确认服务商与模型仍可用，再重试当前节点。'];

  if (status === 401 || /401|unauthorized|invalid api.?key|incorrect api.?key|鉴权|密钥无效/.test(lower)) {
    category = 'auth';
    title = 'API Key 无效或没有权限';
    summary = '渠道拒绝了这次鉴权，通常是 Key 填错、已过期，或服务商与 Key 不匹配。';
    nextActions = [
      '打开「设置 → 模型中心」，重新填写该服务商的 API Key 并保存。',
      '确认 Key 属于当前渠道（不要把 A 站的 Key 填到 B 站）。',
      '保存后点一次「测试连接」，通过再重试当前节点。',
    ];
  } else if (status === 404 || /404|not found|model.*not.*exist|no such model|模型不存在|端点不存在/.test(lower)) {
    category = 'not_found';
    title = '模型或接口地址不存在';
    summary = '渠道找不到请求的模型或路径，通常是模型 ID 写错，或 baseUrl 少了 /v1。';
    nextActions = [
      '在「模型中心」重新拉取模型列表，选一个真实存在的模型 ID。',
      '检查 baseUrl 是否包含 /v1（例如 https://api.deepseek.com/v1）。',
      '本机 Ollama 请确认服务已启动，且模型已经 pull 到本机。',
    ];
  } else if (status === 429 || /429|rate.?limit|too many requests|quota|insufficient|余额|限流|额度/.test(lower)) {
    category = 'rate_limit';
    title = '触发限流或余额不足';
    summary = '渠道暂时拒绝继续调用，可能是请求太密、并发过高，或账户余额不足。';
    nextActions = [
      '等 1-2 分钟后重试，避免连续点击运行。',
      '到服务商控制台确认余额与额度是否充足。',
      '在「模型中心」切换到备用模型，或降低同时运行的任务数。',
    ];
  } else if (/enotfound|eai_again|getaddrinfo|dns|域名.*解析|无法解析/.test(lower)) {
    category = 'network';
    title = '渠道域名无法解析';
    summary = '本机没有解析到该渠道域名，通常是断网、代理未开，或 baseUrl 拼写有误。';
    nextActions = [
      '检查网络连接与代理设置，确认浏览器能打开该服务商官网。',
      '核对 baseUrl 域名拼写（不要多写空格或路径）。',
      '如果是本机模型，确认 Ollama 正在 127.0.0.1:11434 运行。',
    ];
  } else if (/timeout|timed out|etimedout|econnaborted|超时|aborted/.test(lower)) {
    category = 'timeout';
    title = '请求超时';
    summary = '渠道在规定时间内没有返回，可能是网络慢、模型排队，或这次任务量太大。';
    nextActions = [
      '减少一次生成的分镜/字数，或换更小的模型再试。',
      '检查代理与网络是否稳定，稍后重试。',
      '本机模型首次加载较慢，等模型就绪后再点运行。',
    ];
  } else if (status === 400) {
    category = 'bad_request';
    title = '请求参数不被渠道接受';
    summary = '渠道能连上，但这次请求格式或参数不被支持。';
    nextActions = [
      '确认该模型支持当前能力（文本 / 图像 / 视频 / 语音）。',
      '在模型中心重新测试连接，并按提示关闭不支持的思考参数。',
      '换一个同能力的默认模型再试。',
    ];
  } else if (status >= 500) {
    category = 'server_error';
    title = '渠道服务暂时异常';
    summary = '渠道自身返回了服务器错误，通常与本地配置无关。';
    nextActions = ['稍等几分钟再试。', '在模型中心切换到备用渠道。'];
  }

  return {
    ok: false,
    category,
    title,
    httpStatus: status || null,
    channel,
    model: model || '',
    summary,
    nextActions,
    rawMessage: message,
    card: {
      tone: category === 'timeout' || category === 'server_error' ? 'warn' : 'err',
      headline: `${channel}${status ? ` · HTTP ${status}` : ''} · ${title}`,
    },
  };
}

module.exports = { explainError };
