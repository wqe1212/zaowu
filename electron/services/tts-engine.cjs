'use strict';
/**
 * 中文语音合成引擎（模块一 BYOK TTS）：
 * 1. 用户显式配置的 TTS 服务商优先：openai_tts / fish_audio / minimax_tts / edge_tts_free；
 * 2. 显式配置远端 TTS 且调用失败时必须抛出明确中文错误（provider / HTTP 状态 / 原因 / retryable），
 *    绝不静默退回 Windows SAPI 或 FFmpeg 蜂鸣；只有显式选择 edge_tts_free / windows-tts-native 才允许对应兜底；
 * 3. 无对白镜头利用 FFmpeg 生成严格对齐时长的静音音轨，保障拼接声画完全同步。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process'); // execFileSync 仅保留给 legacy 同步 probe 导出
const { normalizeShot } = require('../../shared/shot-normalizer.cjs');

function execFileAsync(file, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (err, stdout, stderr) => {
      if (err) {
        err.stderr = stderr;
        reject(err);
        return;
      }
      resolve(stdout);
    });
  });
}
const {
  applyVoiceCastToShots,
  resolveVoiceForShot,
  normalizeVoiceCast,
  normalizeSpeechSpeed,
  speedToEdgeRate,
} = require('../../shared/voice-cast.cjs');

const EDGE_TTS_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_TTS_CHROMIUM_VER = '130.0.2849.68';
const DEFAULT_EDGE_VOICE = 'zh-CN-YunxiNeural';

const TTS_PROTOCOLS = Object.freeze({
  OPENAI: 'openai_tts',
  FISH: 'fish_audio',
  MINIMAX: 'minimax_tts',
  EDGE_FREE: 'edge_tts_free',
});

const TTS_PROTOCOL_LABELS = Object.freeze({
  openai_tts: 'OpenAI 兼容 TTS',
  fish_audio: 'Fish Audio',
  minimax_tts: 'MiniMax Speech',
  edge_tts_free: 'Edge TTS 免费通道',
  windows_tts_native: 'Windows 本机语音',
});

function createAbortError(message = '用户已取消语音合成任务。') {
  const err = new Error(message);
  err.name = 'AbortError';
  err.code = 'ABORT_ERR';
  err.aborted = true;
  return err;
}

function isAbortError(err, signal = null) {
  return Boolean(
    signal?.aborted
    || err?.aborted
    || err?.name === 'AbortError'
    || err?.code === 'ABORT_ERR',
  );
}

function combineAbortSignal(timeoutMs, abortSignal = null) {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  if (!abortSignal) return timeoutSignal;
  if (abortSignal.aborted) throw createAbortError();
  if (typeof AbortSignal.any === 'function') {
    return AbortSignal.any([timeoutSignal, abortSignal]);
  }
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(abortSignal.reason || createAbortError());
  const onTimeout = () => ctrl.abort(timeoutSignal.reason || new Error('语音请求超时'));
  abortSignal.addEventListener('abort', onAbort, { once: true });
  timeoutSignal.addEventListener('abort', onTimeout, { once: true });
  return ctrl.signal;
}

function killChildProcess(child) {
  if (!child || child.killed) return;
  try {
    child.kill('SIGKILL');
  } catch {
    try { child.kill(); } catch {}
  }
}

function generateEdgeSecMsGec() {
  // Windows FILETIME ticks since 1601-01-01，每 5 分钟取整量化并算 SHA-256
  const unixSec = Math.floor(Date.now() / 1000);
  let ticks = unixSec + 11644473600;
  ticks -= ticks % 300;
  const ticks100ns = BigInt(ticks) * 10000000n;
  const strToHash = `${ticks100ns.toString()}${EDGE_TTS_TOKEN}`;
  return crypto.createHash('sha256').update(strToHash, 'ascii').digest('hex').toUpperCase();
}

function escapeXml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function truncateText(value, max = 180) {
  const s = String(value || '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function redactSecretText(value, apiKey = '') {
  let out = String(value || '');
  const key = String(apiKey || '').trim();
  if (key.length >= 4) out = out.split(key).join('••••');
  return out;
}

/** 带 retryable / HTTP 状态 / provider 语义的统一 TTS 错误（不包含任何密钥）。 */
function createTtsProviderError({
  providerName = '',
  providerId = '',
  protocol = '',
  status = 0,
  reason = '',
  retryable = false,
  apiKey = '',
} = {}) {
  const label = String(providerName || '').trim() || TTS_PROTOCOL_LABELS[protocol] || protocol || '自配 TTS 服务商';
  const statusText = Number(status) > 0 ? `HTTP ${Number(status)}` : '网络/连接异常';
  const cleanReason = truncateText(redactSecretText(reason, apiKey), 220) || '服务商未返回具体原因';
  const retryText = retryable
    ? '可重试（retryable=true）：请检查网络后点击重试，或切换备选 TTS 服务商。'
    : '暂不可重试（retryable=false）：请检查服务商地址、密钥与音色配置后再试。';
  const err = new Error(`TTS 服务商「${label}」调用失败（${statusText}）：${cleanReason}。${retryText}`);
  err.name = 'TtsProviderError';
  err.code = 'TTS_PROVIDER_ERROR';
  err.providerId = String(providerId || '');
  err.providerName = label;
  err.protocol = String(protocol || '');
  err.status = Number(status) || 0;
  err.retryable = Boolean(retryable);
  return err;
}

function isRetryableHttpStatus(status) {
  const code = Number(status) || 0;
  return code === 408 || code === 409 || code === 425 || code === 429 || code >= 500;
}

function extractErrorReasonFromJson(json) {
  if (!json || typeof json !== 'object') return '';
  const candidates = [
    json.error?.message,
    json.error?.msg,
    typeof json.error === 'string' ? json.error : '',
    json.message,
    json.msg,
    json.detail,
    json.base_resp?.status_msg,
    json.base_resp?.status_message,
    json.data?.message,
    json.data?.msg,
  ];
  for (const c of candidates) {
    const s = String(c || '').trim();
    if (s) return s;
  }
  return '';
}

async function readErrorReason(res, apiKey = '') {
  let raw = '';
  try {
    if (res && typeof res.text === 'function') raw = await res.text();
  } catch {}
  if (!raw) {
    try {
      if (res && typeof res.arrayBuffer === 'function') {
        raw = Buffer.from(await res.arrayBuffer()).toString('utf8');
      }
    } catch {}
  }
  raw = String(raw || '').trim();
  if (!raw) return String(res?.statusText || '').trim();
  try {
    const parsed = JSON.parse(raw);
    const reason = extractErrorReasonFromJson(parsed);
    if (reason) return reason;
  } catch {}
  return redactSecretText(raw.slice(0, 300), apiKey);
}

function parseCustomHeaders(raw) {
  if (!raw) return {};
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    const out = {};
    for (const [k, v] of Object.entries(raw)) {
      if (k && v !== undefined && v !== null) out[String(k)] = String(v);
    }
    return out;
  }
  try {
    const parsed = JSON.parse(String(raw));
    return parseCustomHeaders(parsed);
  } catch {
    return {};
  }
}

async function ensureParentDir(filePath) {
  await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
}

async function readAudioBuffer(res) {
  if (!res || typeof res.arrayBuffer !== 'function') {
    throw new Error('TTS 服务商响应缺少可读取的音频数据');
  }
  return Buffer.from(await res.arrayBuffer());
}

function assertAudioBuffer(buf, { providerName = '', protocol = '', apiKey = '' } = {}) {
  if (!buf || buf.length < 64) {
    throw createTtsProviderError({
      providerName,
      protocol,
      status: 200,
      reason: '服务商返回的音频为空或长度异常',
      retryable: true,
      apiKey,
    });
  }
  return buf;
}

function buildOpenAiEndpoint(baseUrl = '') {
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/\/audio\/speech$/i.test(clean)) return clean;
  if (/\/v\d+(alpha\d*|beta\d*)?$/i.test(clean)) return `${clean}/audio/speech`;
  return `${clean}/v1/audio/speech`;
}

function buildFishEndpoint(baseUrl = '') {
  const raw = String(baseUrl || '').trim().replace(/\/+$/, '') || 'https://api.fish.audio';
  if (/\/v1\/tts$/i.test(raw)) return raw;
  if (/\/v1$/i.test(raw)) return `${raw}/tts`;
  return `${raw}/v1/tts`;
}

function buildMinimaxEndpoint({ endpoint = '', baseUrl = '' } = {}) {
  const direct = String(endpoint || '').trim();
  if (direct) return direct;
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!clean) return '';
  if (/t2a[_/]?v2/i.test(clean)) return clean;
  return `${clean}/v1/t2a_v2`;
}

function decodeAudioPayload(payload) {
  if (Buffer.isBuffer(payload)) return payload;
  let raw = String(payload || '').trim();
  if (!raw) return Buffer.alloc(0);
  const dataUrl = /^data:audio\/[^;]+;base64,(.+)$/i.exec(raw);
  if (dataUrl) raw = dataUrl[1];
  if (/^[0-9a-f]+$/i.test(raw) && raw.length % 2 === 0) {
    try { return Buffer.from(raw, 'hex'); } catch {}
  }
  try { return Buffer.from(raw, 'base64'); } catch {}
  return Buffer.alloc(0);
}

function createFetchSignal(abortSignal) {
  return combineAbortSignal(30000, abortSignal);
}

async function fetchOrThrow(fetchImpl, url, options, meta) {
  try {
    return await fetchImpl(url, options);
  } catch (err) {
    if (meta?.abortSignal?.aborted) throw createAbortError();
    if (isAbortError(err, null)) {
      throw createTtsProviderError({
        ...meta,
        status: 0,
        reason: '请求超时或连接被中断',
        retryable: true,
      });
    }
    const causeCode = String(err?.cause?.code || err?.code || '').trim();
    const reason = causeCode === 'ECONNREFUSED'
      ? '无法连接到 TTS 服务商，请检查 Base URL 是否正确'
      : `网络连接失败${causeCode ? `（${causeCode}）` : ''}`;
    const wrapped = createTtsProviderError({
      ...meta,
      status: 0,
      reason,
      retryable: true,
    });
    wrapped.cause = err;
    throw wrapped;
  }
}

async function ensureHttpOk(res, meta) {
  if (res && res.ok) return;
  const status = Number(res?.status) || 0;
  const reason = await readErrorReason(res, meta?.apiKey);
  throw createTtsProviderError({
    ...meta,
    status,
    reason: reason || (status >= 500 ? '服务商内部错误' : '服务商拒绝了本次语音合成请求'),
    retryable: isRetryableHttpStatus(status),
  });
}

/**
 * OpenAI 兼容 /v1/audio/speech：model/input/voice/speed/response_format 全量透传，voice 不再写死 alloy。
 */
async function callOpenAiTts({
  baseUrl,
  apiKey = '',
  model = '',
  text,
  voice = '',
  speed = 1,
  responseFormat = 'mp3',
  outMp3Path,
  customHeaders = '',
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();
  const endpoint = buildOpenAiEndpoint(baseUrl);
  if (!endpoint) {
    throw createTtsProviderError({
      providerName: 'OpenAI 兼容 TTS',
      protocol: TTS_PROTOCOLS.OPENAI,
      status: 0,
      reason: '尚未配置 TTS Base URL',
      retryable: false,
      apiKey,
    });
  }
  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error('待合成语音文本为空');

  const headers = {
    'Content-Type': 'application/json',
    ...parseCustomHeaders(customHeaders),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const payload = {
    model: String(model || 'tts-1').trim(),
    input: cleanText,
    voice: String(voice || '').trim() || 'alloy',
    speed: Math.min(4, Math.max(0.25, Number(speed) || 1)),
    response_format: String(responseFormat || 'mp3').trim() || 'mp3',
  };
  const meta = {
    providerName: 'OpenAI 兼容 TTS',
    protocol: TTS_PROTOCOLS.OPENAI,
    apiKey,
    abortSignal: effSignal,
  };
  const res = await fetchOrThrow(fetchImpl, endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: createFetchSignal(effSignal),
  }, meta);
  if (effSignal?.aborted) throw createAbortError();
  await ensureHttpOk(res, meta);
  const buf = assertAudioBuffer(await readAudioBuffer(res), meta);
  await ensureParentDir(outMp3Path);
  await fs.promises.writeFile(outMp3Path, buf);
  return outMp3Path;
}

/** 兼容旧调用签名：内部统一走 openai_tts，默认音色仍可显式传入。 */
async function callRemoteTts({
  baseUrl,
  apiKey,
  model,
  text,
  voice = '',
  speed = 1,
  outMp3Path,
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  return callOpenAiTts({
    baseUrl,
    apiKey,
    model,
    text,
    voice,
    speed,
    outMp3Path,
    abortSignal,
    signal,
    fetchImpl,
  });
}

/**
 * Fish Audio 原生协议：POST {baseUrl}/v1/tts，Authorization Bearer + model header，
 * body { text, reference_id, format:'mp3', latency:'balanced', prosody:{ speed } }。
 */
async function callFishAudioTts({
  baseUrl,
  apiKey = '',
  model = '',
  text,
  voice = '',
  speed = 1,
  outMp3Path,
  customHeaders = '',
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();
  const endpoint = buildFishEndpoint(baseUrl);
  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error('待合成语音文本为空');
  const cleanVoice = String(voice || '').trim();
  const headers = {
    'Content-Type': 'application/json',
    model: String(model || 's3-pro-free').trim() || 's3-pro-free',
    ...parseCustomHeaders(customHeaders),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const body = {
    text: cleanText,
    format: 'mp3',
    latency: 'balanced',
    prosody: { speed: normalizeSpeechSpeed(speed, 1) },
  };
  if (cleanVoice) body.reference_id = cleanVoice;
  const meta = {
    providerName: 'Fish Audio',
    protocol: TTS_PROTOCOLS.FISH,
    apiKey,
    abortSignal: effSignal,
  };
  let buf = null;
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (effSignal?.aborted) throw createAbortError();
    try {
      const res = await fetchOrThrow(fetchImpl, endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: createFetchSignal(effSignal, 45000),
      }, meta);
      if (effSignal?.aborted) throw createAbortError();
      await ensureHttpOk(res, meta);
      buf = assertAudioBuffer(await readAudioBuffer(res), meta);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      if (effSignal?.aborted || err?.aborted || err?.retryable === false || attempt >= 3) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  if (lastErr) throw lastErr;
  await ensureParentDir(outMp3Path);
  await fs.promises.writeFile(outMp3Path, buf);
  return outMp3Path;
}

/**
 * MiniMax Speech 兼容协议：endpoint 可配置，支持 voice_id / speed / emotion。
 * 既兼容直接返回 MP3 二进制的代理，也兼容官方 { data: { audio: <hex> } } JSON。
 */
async function callMinimaxTts({
  endpoint = '',
  baseUrl = '',
  apiKey = '',
  model = '',
  text,
  voice = '',
  speed = 1,
  emotion = '',
  outMp3Path,
  customHeaders = '',
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();
  const target = buildMinimaxEndpoint({ endpoint, baseUrl });
  if (!target) {
    throw createTtsProviderError({
      providerName: 'MiniMax Speech',
      protocol: TTS_PROTOCOLS.MINIMAX,
      status: 0,
      reason: '尚未配置 MiniMax TTS endpoint（ttsEndpoint 或 baseUrl 至少填写一项）',
      retryable: false,
      apiKey,
    });
  }
  const cleanText = String(text || '').trim();
  if (!cleanText) throw new Error('待合成语音文本为空');
  const cleanVoice = String(voice || '').trim();
  if (!cleanVoice) {
    throw createTtsProviderError({
      providerName: 'MiniMax Speech',
      protocol: TTS_PROTOCOLS.MINIMAX,
      status: 0,
      reason: '尚未配置 voice_id 音色 ID',
      retryable: false,
      apiKey,
    });
  }
  const headers = {
    'Content-Type': 'application/json',
    ...parseCustomHeaders(customHeaders),
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const voiceSetting = {
    voice_id: cleanVoice,
    speed: normalizeSpeechSpeed(speed, 1),
    vol: 1,
    pitch: 0,
  };
  if (String(emotion || '').trim()) voiceSetting.emotion = String(emotion).trim();
  const payload = {
    model: String(model || 'speech-02-hd').trim() || 'speech-02-hd',
    text: cleanText,
    stream: false,
    voice_setting: voiceSetting,
    audio_setting: {
      sample_rate: 32000,
      bitrate: 128000,
      format: 'mp3',
      channel: 1,
    },
  };
  const meta = {
    providerName: 'MiniMax Speech',
    protocol: TTS_PROTOCOLS.MINIMAX,
    apiKey,
    abortSignal: effSignal,
  };
  const res = await fetchOrThrow(fetchImpl, target, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: createFetchSignal(effSignal),
  }, meta);
  if (effSignal?.aborted) throw createAbortError();
  await ensureHttpOk(res, meta);
  const raw = await readAudioBuffer(res);
  const trimmedText = raw.toString('utf8').trimStart();
  const looksJson = trimmedText.startsWith('{');
  let audioBuf = raw;
  if (looksJson) {
    let parsed = null;
    try { parsed = JSON.parse(trimmedText); } catch {}
    if (!parsed) {
      throw createTtsProviderError({
        ...meta,
        status: 200,
        reason: '服务商返回了无法解析的 JSON 响应',
        retryable: true,
      });
    }
    const statusCode = Number(parsed.base_resp?.status_code ?? parsed.status_code ?? 0);
    if (statusCode !== 0) {
      throw createTtsProviderError({
        ...meta,
        status: 200,
        reason: parsed.base_resp?.status_msg || parsed.status_msg || `服务商业务状态码 ${statusCode}`,
        retryable: false,
      });
    }
    const audioPayload = parsed.data?.audio ?? parsed.audio ?? parsed.data?.audio_file ?? parsed.data?.audio_base64;
    audioBuf = decodeAudioPayload(audioPayload);
  }
  const buf = assertAudioBuffer(audioBuf, meta);
  await ensureParentDir(outMp3Path);
  await fs.promises.writeFile(outMp3Path, buf);
  return outMp3Path;
}

/**
 * 轻量化 Microsoft Edge TTS (`edge-tts-free`) 原生 WebSocket 客户端（零外部 NPM 依赖，使用 Node 内置 WebSocket）。
 */
function callEdgeTtsFree({
  text,
  voice = DEFAULT_EDGE_VOICE,
  rate = '+0%',
  outMp3Path,
  timeoutMs = 20000,
  abortSignal = null,
  signal = null,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) {
    return Promise.reject(createAbortError());
  }
  const WS = globalThis.WebSocket;
  if (typeof WS !== 'function') {
    return Promise.reject(new Error('当前运行环境缺少原生 WebSocket 支持'));
  }
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    return Promise.reject(new Error('待合成语音文本为空'));
  }

  const reqId = crypto.randomUUID().replace(/-/g, '');
  const secMsGec = generateEdgeSecMsGec();
  const wssUrl = `wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1?TrustedClientToken=${EDGE_TTS_TOKEN}&Sec-MS-GEC=${secMsGec}&Sec-MS-GEC-Version=1-${EDGE_TTS_CHROMIUM_VER}&ConnectionId=${reqId}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks = [];
    let ws;

    const detachAbort = () => {
      if (effSignal) {
        try { effSignal.removeEventListener('abort', onAbort); } catch {}
      }
    };

    const fail = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      detachAbort();
      try { ws?.close(); } catch {}
      reject(err instanceof Error ? err : new Error(String(err || 'Edge TTS 失败')));
    };

    const onAbort = () => fail(createAbortError());

    const timer = setTimeout(() => {
      fail(new Error('Edge TTS 连接或合成超时'));
    }, timeoutMs);

    if (effSignal) {
      if (effSignal.aborted) {
        onAbort();
        return;
      }
      effSignal.addEventListener('abort', onAbort, { once: true });
    }

    try {
      ws = new WS(wssUrl, {
        headers: {
          'User-Agent': `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${EDGE_TTS_CHROMIUM_VER.split('.')[0]}.0.0.0 Safari/537.36 Edg/${EDGE_TTS_CHROMIUM_VER.split('.')[0]}.0.0.0`,
          Origin: 'chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold',
        },
      });
    } catch (err) {
      fail(err);
      return;
    }

    ws.binaryType = 'arraybuffer';

    ws.addEventListener('open', () => {
      if (effSignal?.aborted) {
        onAbort();
        return;
      }
      const dateStr = new Date().toString();
      const cfgMsg = `X-Timestamp:${dateStr}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}`;
      ws.send(cfgMsg);

      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='zh-CN'><voice name='${escapeXml(voice)}'><prosody pitch='+0Hz' rate='${escapeXml(rate)}' volume='+0%'>${escapeXml(cleanText)}</prosody></voice></speak>`;
      const ssmlMsg = `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${dateStr}Z\r\nPath:ssml\r\n\r\n${ssml}`;
      ws.send(ssmlMsg);
    });

    ws.addEventListener('message', (ev) => {
      if (typeof ev.data === 'string') {
        if (ev.data.includes('Path:turn.end')) {
          clearTimeout(timer);
          detachAbort();
          if (settled) return;
          if (chunks.length === 0) {
            fail(new Error('Edge TTS 未返回有效音频分片'));
            return;
          }
          settled = true;
          try { ws.close(); } catch {}
          const audioBuf = Buffer.concat(chunks);
          void (async () => {
            try {
              await ensureParentDir(outMp3Path);
              await fs.promises.writeFile(outMp3Path, audioBuf);
              resolve(outMp3Path);
            } catch (err) {
              reject(err);
            }
          })();
        }
        return;
      }

      if (ev.data instanceof ArrayBuffer) {
        const buf = Buffer.from(ev.data);
        if (buf.length < 2) return;
        const headerLen = buf.readUInt16BE(0);
        const audioOffset = 2 + headerLen;
        if (audioOffset < buf.length) {
          const headerText = buf.slice(2, audioOffset).toString('utf8');
          if (headerText.includes('Path:audio')) {
            chunks.push(buf.slice(audioOffset));
          }
        }
      }
    });

    ws.addEventListener('error', () => fail(new Error('Edge TTS WebSocket 连接错误')));
    ws.addEventListener('close', () => {
      if (!settled) fail(new Error('Edge TTS 连接意外中断'));
    });
  });
}

// [legacy-sync] 同步兼容导出；synthesizeShotAudio 主路径已全部改用 probeAudioDurationAsync
function probeAudioDuration(ffprobePath, audioPath) {
  if (!ffprobePath || !audioPath || !fs.existsSync(audioPath)) return 0;
  try {
    const out = execFileSync( // [legacy-sync]
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', audioPath],
      { encoding: 'utf8', timeout: 5000 },
    );
    const val = Number.parseFloat(out.trim());
    return Number.isFinite(val) ? val : 0;
  } catch {
    return 0;
  }
}

/** 异步 ffprobe 时长，避免主进程热路径同步阻塞；失败时安全返回 0。 */
function probeAudioDurationAsync(ffprobePath, audioPath) {
  return new Promise((resolve) => {
    if (!ffprobePath || !audioPath || !fs.existsSync(audioPath)) {
      resolve(0);
      return;
    }
    execFile(
      ffprobePath,
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', audioPath],
      { encoding: 'utf8', timeout: 5000, windowsHide: true },
      (err, stdout) => {
        if (err) {
          resolve(0);
          return;
        }
        const val = Number.parseFloat(String(stdout || '').trim());
        resolve(Number.isFinite(val) ? val : 0);
      },
    );
  });
}

async function generateSilentWav(ffmpegPath, outPath, durationSec = 3, abortSignal = null) {
  if (abortSignal?.aborted) throw createAbortError();
  await ensureParentDir(outPath);
  if (ffmpegPath) {
    await execFileAsync(
      ffmpegPath,
      ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(Math.max(0.5, durationSec)), '-c:a', 'pcm_s16le', outPath],
      { timeout: 15000, stdio: 'ignore', windowsHide: true },
    );
    return { ok: true, audioPath: outPath, durationSec, engineUsed: 'silent' };
  }
  throw new Error('缺少 FFmpeg，无法生成空镜静音轨。');
}

async function generateAudibleSynthTrack(ffmpegPath, outPath, durationSec = 4, index = 0, abortSignal = null) {
  if (abortSignal?.aborted) throw createAbortError();
  await ensureParentDir(outPath);
  const dur = Math.max(1.5, Number(durationSec) || 4);
  if (!ffmpegPath) throw new Error('缺少 FFmpeg，无法合成兜底音轨。');
  const chordRoots = [220, 246.94, 261.63, 293.66];
  const root = chordRoots[index % chordRoots.length];
  const expr = `0.09*sin(2*PI*${root}*t)*(0.5+0.5*sin(2*PI*1.25*t))+0.05*sin(2*PI*${(root * 1.5).toFixed(2)}*t)+0.03*sin(2*PI*${(root * 2).toFixed(2)}*t)*exp(-3*mod(t,0.8))`;
  await execFileAsync(
    ffmpegPath,
    ['-y', '-f', 'lavfi', '-i', `aevalsrc=${expr}:s=24000:d=${dur.toFixed(2)}`, '-af', `afade=t=in:ss=0:d=0.08,afade=t=out:st=${Math.max(0.1, dur - 0.15).toFixed(2)}:d=0.15`, '-c:a', 'pcm_s16le', outPath],
    { timeout: 15000, stdio: 'ignore', windowsHide: true },
  );
  return { ok: true, audioPath: outPath, durationSec: dur, engineUsed: 'ffmpeg-synth-pulse' };
}

async function speakWithWindowsSapi(text, outWavPath, abortSignal = null) {
  if (abortSignal?.aborted) {
    throw createAbortError();
  }
  await ensureParentDir(outWavPath);
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Speech',
    `$text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(text, 'utf8').toString('base64')}'))`,
    `$out = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${Buffer.from(outWavPath, 'utf8').toString('base64')}'))`,
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$zh = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like "zh*" } | Select-Object -First 1',
    'if ($zh) { $s.SelectVoice($zh.VoiceInfo.Name) }',
    '$s.Rate = 0',
    '$s.SetOutputToWaveFile($out)',
    '$s.Speak($text)',
    '$s.Dispose()',
  ].join('\n');
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');

  return new Promise((resolve, reject) => {
    let settled = false;
    const child = execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { timeout: 30000, windowsHide: true },
      (err) => {
        if (abortSignal) {
          try { abortSignal.removeEventListener('abort', onAbort); } catch {}
        }
        if (settled) return;
        settled = true;
        if (abortSignal?.aborted) reject(createAbortError());
        else if (err) reject(new Error(`系统语音合成失败：${err.message}`));
        else resolve(outWavPath);
      },
    );

    const onAbort = () => {
      killChildProcess(child);
      if (settled) return;
      settled = true;
      reject(createAbortError());
    };

    if (abortSignal) {
      if (abortSignal.aborted) {
        onAbort();
      } else {
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }
    }
  });
}

function hasOwn(obj, key) {
  return Boolean(obj && Object.prototype.hasOwnProperty.call(obj, key));
}

function resolveTtsRuntimeSettings(providerConfig = {}) {
  const cfg = providerConfig && typeof providerConfig === 'object' ? providerConfig : {};
  // 关键：主进程的 getRuntimeProvider 总是带着空的 ttsBaseUrl/ttsApiKey 键。
  // 只判断「键存在」会把 LLM 的 baseUrl/apiKey 误当成 TTS 服务商，未配置 TTS 时直接 401。
  // 必须判断这些字段是否真的有值。
  const rawTtsBaseUrl = String(cfg.ttsBaseUrl || '').trim();
  const rawTtsApiKey = String(cfg.ttsApiKey || '').trim();
  const rawTtsProtocol = String(cfg.ttsProtocol || '').trim();
  const rawTtsProviderId = String(cfg.ttsProviderId || '').trim();
  const hasTtsRuntimeShape = Boolean(rawTtsBaseUrl || rawTtsApiKey || rawTtsProtocol || rawTtsProviderId);
  const explicitModel = String(cfg.ttsModel || cfg.ttsModelId || '').trim();
  const hasLegacyTtsModel = Boolean(
    explicitModel
    && explicitModel !== 'edge-tts-free'
    && explicitModel !== 'edge_tts_free'
    && explicitModel !== 'windows-tts-native'
    && explicitModel !== 'windows_tts_native',
  );
  // 只有显式 TTS 运行时或显式 ttsModel 才启用远程 TTS。
  // ttsBaseUrl 为空时绝不回落到 LLM 的 baseUrl，避免把文本模型/LLM Key 当成配音服务。
  const baseUrl = String((hasTtsRuntimeShape ? rawTtsBaseUrl : (hasLegacyTtsModel ? cfg.baseUrl : '')) || '').trim();
  const apiKey = String((hasTtsRuntimeShape ? rawTtsApiKey : (hasLegacyTtsModel ? cfg.apiKey : '')) || '').trim();
  const customHeaders = hasTtsRuntimeShape
    ? (cfg.ttsCustomHeaders !== undefined ? cfg.ttsCustomHeaders : cfg.customHeaders)
    : (hasLegacyTtsModel ? cfg.customHeaders : '');
  const model = explicitModel;
  return {
    cfg,
    hasTtsRuntimeShape,
    baseUrl,
    apiKey,
    customHeaders,
    model,
    ttsVoiceId: String(cfg.ttsVoiceId || '').trim(),
    defaultVoiceId: String(cfg.ttsDefaultVoiceId || cfg.defaultVoiceId || '').trim(),
    legacyVoice: String(cfg.voice || '').trim(),
    ttsEndpoint: String(cfg.ttsEndpoint || '').trim(),
    ttsSpeed: cfg.ttsSpeed !== undefined ? cfg.ttsSpeed : cfg.speed,
    ttsEmotion: String(cfg.ttsEmotion || cfg.emotion || '').trim(),
    responseFormat: String(cfg.ttsResponseFormat || cfg.responseFormat || 'mp3').trim() || 'mp3',
    providerId: String(hasTtsRuntimeShape ? (cfg.ttsProviderId || '') : (cfg.providerId || '')).trim(),
    providerName: String(cfg.ttsProviderName || '').trim()
      || (hasTtsRuntimeShape ? '' : String(cfg.providerName || '').trim()),
  };
}

function resolveProtocol(settings) {
  const model = String(settings.model || '').trim().toLowerCase();
  if (model === 'windows-tts-native' || model === 'windows_tts_native') return 'windows_tts_native';
  const explicit = String(settings.cfg.ttsProtocol || '').trim().toLowerCase();
  if (Object.values(TTS_PROTOCOLS).includes(explicit)) return explicit;
  if (model === 'edge-tts-free' || model === 'edge_tts_free') return TTS_PROTOCOLS.EDGE_FREE;
  if (settings.baseUrl) return TTS_PROTOCOLS.OPENAI;
  return TTS_PROTOCOLS.EDGE_FREE;
}

function firstNonEmpty(...values) {
  for (const v of values) {
    const s = String(v || '').trim();
    if (s) return s;
  }
  return '';
}

function resolveShotSpeed(shot, settings, fallback = 1) {
  const candidates = [
    shot?.voiceCastSpeed,
    typeof shot?.speed === 'number' ? shot.speed : undefined,
    typeof shot?.speechSpeed === 'number' ? shot.speechSpeed : undefined,
    settings.ttsSpeed,
  ];
  for (const c of candidates) {
    if (c === undefined || c === null || c === '') continue;
    const n = Number(c);
    if (Number.isFinite(n)) return normalizeSpeechSpeed(n, fallback);
  }
  return normalizeSpeechSpeed(fallback, 1);
}

function looksLikeEdgeVoice(value) {
  const s = String(value || '').trim();
  if (!s) return false;
  return /Neural$/i.test(s) || /^[a-z]{2,3}-[A-Z]{2,3}-[A-Za-z0-9]+$/i.test(s);
}

function resolveEdgeVoice(shot, settings) {
  const candidates = [
    shot?.voice,
    settings.ttsVoiceId,
    settings.defaultVoiceId,
    settings.legacyVoice,
  ];
  for (const c of candidates) {
    if (looksLikeEdgeVoice(c)) return String(c).trim();
  }
  return DEFAULT_EDGE_VOICE;
}

async function statSize(filePath) {
  try {
    const st = await fs.promises.stat(filePath);
    return st && st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

/** 裁掉 Windows SAPI WAV 末尾多余静音（通常 0.8s+），保留 0.14s 自然收尾，避免镜尾长时间留白。 */
/** 直接读 PCM WAV 头算时长（dataSize / byteRate），与 ffprobe 对未压缩 WAV 的结果一致；省去每段一次 ffprobe 子进程。 */
async function wavDurationSecByHeader(filePath) {
  try {
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const st = await fh.stat();
      const len = Math.min(st.size, 131072);
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, len, 0);
      if (len < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return 0;
      let off = 12; let byteRate = 0; let dataSize = 0;
      while (off + 8 <= len) {
        const id = buf.toString('ascii', off, off + 4);
        const sz = buf.readUInt32LE(off + 4);
        if (id === 'fmt ' && off + 24 <= len) byteRate = buf.readUInt32LE(off + 16);
        else if (id === 'data') {
          dataSize = (sz === 0 || sz === 0xFFFFFFFF) ? Math.max(0, st.size - (off + 8)) : Math.min(sz, Math.max(0, st.size - (off + 8)));
          break;
        }
        off += 8 + sz + (sz % 2);
      }
      return byteRate > 0 && dataSize > 0 ? dataSize / byteRate : 0;
    } finally { await fh.close(); }
  } catch { return 0; }
}

async function trimTrailingSilenceWav(ffmpegPath, ffprobePath, wavPath, abortSignal = null) {
  if (!ffmpegPath || !wavPath || abortSignal?.aborted) return;
  const origSize = await statSize(wavPath);
  if (origSize <= 512) return;
  const trimPath = `${wavPath}.trim.wav`;
  try {
    await execFileAsync(
      ffmpegPath,
      [
        '-y',
        '-i', wavPath,
        '-af', 'areverse,silenceremove=start_periods=1:start_threshold=-42dB:start_silence=0.14,areverse',
        '-c:a', 'pcm_s16le',
        trimPath,
      ],
      { timeout: 15000, stdio: 'ignore', windowsHide: true },
    );
    const trimmedSize = await statSize(trimPath);
    if (trimmedSize > 512) {
      const trimmedDur = (await wavDurationSecByHeader(trimPath)) || (ffprobePath ? await probeAudioDurationAsync(ffprobePath, trimPath) : 1);
      if (trimmedDur >= 0.35) {
        await fs.promises.rename(trimPath, wavPath);
        return;
      }
    }
  } catch {
    // 裁剪失败安全回退，保留原音轨
  }
  try { await fs.promises.unlink(trimPath); } catch {}
}


/** 一次 PowerShell 进程内用同一 SpeechSynthesizer 顺序合成多段（输出 WAV 与逐段调用逐字节一致；仅省去重复进程启动）。 */
async function speakBatchWithWindowsSapi(items = [], abortSignal = null) {
  if (abortSignal?.aborted) throw createAbortError();
  const list = (Array.isArray(items) ? items : []).filter((it) => it && it.outWavPath);
  if (!list.length) return [];
  for (const it of list) await ensureParentDir(it.outWavPath);
  const pairs = list.map((it) => `@('${Buffer.from(String(it.text || ''), 'utf8').toString('base64')}','${Buffer.from(String(it.outWavPath), 'utf8').toString('base64')}')`).join(',');
  const psScript = [
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Speech',
    `$items = @(${pairs})`,
    '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
    '$zh = $s.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Culture.Name -like "zh*" } | Select-Object -First 1',
    'if ($zh) { $s.SelectVoice($zh.VoiceInfo.Name) }',
    '$s.Rate = 0',
    'foreach ($it in $items) { $text = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($it[0])); $out = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($it[1])); $s.SetOutputToWaveFile($out); $s.Speak($text); $s.SetOutputToNull() }',
    '$s.Dispose()',
  ].join('\n');
  const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
  return new Promise((resolve, reject) => {
    let settled = false;
    const child = execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], { timeout: 60000, windowsHide: true }, (err) => {
      if (abortSignal) { try { abortSignal.removeEventListener('abort', onAbort); } catch {} }
      if (settled) return;
      settled = true;
      if (abortSignal?.aborted) reject(createAbortError());
      else if (err) reject(new Error(`系统语音批量合成失败：${err.message}`));
      else resolve(list.map((it) => it.outWavPath));
    });
    const onAbort = () => { killChildProcess(child); if (settled) return; settled = true; reject(createAbortError()); };
    if (abortSignal) { if (abortSignal.aborted) onAbort(); else abortSignal.addEventListener('abort', onAbort, { once: true }); }
  });
}

/** 首版 6 镜本机配音批量路径：一次 SAPI 批量生成 + 限并发(3) trim/probe；返回结构与 synthesizeShotAudio(localOnly) 一致。 */
async function synthesizeShotsLocalBatch({ shots = [], outDirRoot, ffmpegPath = '', ffprobePath = '', abortSignal = null, sapiBatchImpl = speakBatchWithWindowsSapi } = {}) {
  const effSignal = abortSignal || null;
  const list = Array.isArray(shots) ? shots : [];
  if (!outDirRoot) throw new Error('缺少 outDirRoot');
  const prepared = list.map((shot, index) => {
    const normShot = normalizeShot(shot, index, index + 1);
    const text = String(normShot.narration || normShot.subtitle || '').trim();
    const baseDur = Math.max(2, Number(normShot.durationSec) || 5);
    const no = String(normShot.shotNo || index + 1).padStart(2, '0');
    const outDir = path.join(outDirRoot, `shot-${no}`);
    const wavPath = path.join(outDir, `audio-${no}.wav`);
    return { index, shot, normShot, text, baseDur, no, outDir, wavPath };
  });
  const withText = prepared.filter((p) => p.text);
  if (withText.length) await sapiBatchImpl(withText.map((p) => ({ text: p.text, outWavPath: p.wavPath })), effSignal);
  const results = new Array(prepared.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (true) {
      if (effSignal?.aborted) throw createAbortError();
      const idx = next; next += 1;
      if (idx >= prepared.length) return;
      const p = prepared[idx];
      if (!p.text) {
        results[idx] = await synthesizeShotAudio({ shot: p.shot, index: idx, outDir: p.outDir, ffmpegPath, ffprobePath, localOnly: true, abortSignal: effSignal });
        continue;
      }
      let size = await statSize(p.wavPath);
      if (size > 512) {
        await trimTrailingSilenceWav(ffmpegPath, ffprobePath, p.wavPath, effSignal);
        size = await statSize(p.wavPath);
        const dur = (await wavDurationSecByHeader(p.wavPath)) || (await probeAudioDurationAsync(ffprobePath, p.wavPath)) || p.baseDur;
        results[idx] = {
          ok: true, shotNo: p.normShot.shotNo || idx + 1, text: p.text, protocol: 'local_preview',
          voiceId: 'windows-sapi-zh', audioPath: p.wavPath, durationSec: dur, engineUsed: 'windows-sapi-zh',
          localOnly: true, fileSizeBytes: size,
        };
      } else {
        results[idx] = await synthesizeShotAudio({ shot: p.shot, index: idx, outDir: p.outDir, ffmpegPath, ffprobePath, localOnly: true, abortSignal: effSignal });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(3, Math.max(1, prepared.length)) }, () => worker()));
  return results;
}

async function synthesizeShotAudio({
  shot,
  index,
  outDir,
  providerConfig = {},
  ffmpegPath = '',
  ffprobePath = '',
  localOnly = false,
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
  edgeTtsImpl = callEdgeTtsFree,
  sapiImpl = speakWithWindowsSapi,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();

  const normShot = normalizeShot(shot, index, index + 1);
  const text = String(normShot.narration || normShot.subtitle || '').trim();
  const baseDur = Math.max(2, Number(normShot.durationSec) || 5);
  const no = String(normShot.shotNo || index + 1).padStart(2, '0');

  if (!text) {
    const silentPath = path.join(outDir, `audio-${no}.wav`);
    return await generateSilentWav(ffmpegPath, silentPath, baseDur, effSignal);
  }

  const settings = resolveTtsRuntimeSettings(providerConfig);
  const protocol = resolveProtocol(settings);
  const protocolLabel = TTS_PROTOCOL_LABELS[protocol] || protocol;
  const providerName = settings.providerName || protocolLabel;
  const speed = resolveShotSpeed(normShot, settings, 1);
  const emotion = firstNonEmpty(normShot.emotion, normShot.voiceEmotion, settings.ttsEmotion);
  const providerVoice = firstNonEmpty(settings.ttsVoiceId, settings.defaultVoiceId, settings.legacyVoice);
  const shotVoice = firstNonEmpty(normShot.voice, normShot.voiceId);
  const voice = shotVoice || providerVoice;
  const commonReturn = {
    shotNo: normShot.shotNo || index + 1,
    text,
    protocol,
    providerId: settings.providerId,
    providerName,
    voiceId: voice,
    speed,
  };

  // 本机预演 / 离线模式：绝不发起任何远端 TTS 请求。
  // 优先 Windows 本机语音；本机语音不可用时用 FFmpeg 合成占位音轨，保证成片有音轨、字幕能对齐。
  if (localOnly) {
    const wavPath = path.join(outDir, `audio-${no}.wav`);
    try {
      await sapiImpl(text, wavPath, effSignal);
      if (effSignal?.aborted) throw createAbortError();
      let size = await statSize(wavPath);
      if (size > 512) {
        await trimTrailingSilenceWav(ffmpegPath, ffprobePath, wavPath, effSignal);
        size = await statSize(wavPath);
        const dur = (await probeAudioDurationAsync(ffprobePath, wavPath)) || baseDur;
        return {
          ok: true,
          ...commonReturn,
          protocol: 'local_preview',
          voiceId: 'windows-sapi-zh',
          audioPath: wavPath,
          durationSec: dur,
          engineUsed: 'windows-sapi-zh',
          localOnly: true,
          fileSizeBytes: size,
        };
      }
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      // 本机语音不可用：继续用 FFmpeg 合成占位音轨
    }
    if (effSignal?.aborted) throw createAbortError();
    const synthRes = await generateAudibleSynthTrack(ffmpegPath, wavPath, baseDur, index, effSignal);
    return {
      ...synthRes,
      ...commonReturn,
      protocol: 'local_preview',
      voiceId: 'ffmpeg-synth-pulse',
      engineUsed: 'ffmpeg-synth-pulse',
      localOnly: true,
    };
  }

  if (protocol === TTS_PROTOCOLS.OPENAI || protocol === TTS_PROTOCOLS.FISH || protocol === TTS_PROTOCOLS.MINIMAX) {
    if (effSignal?.aborted) throw createAbortError();
    const mp3Path = path.join(outDir, `audio-${no}.mp3`);
    const commonErrorMeta = {
      providerName,
      providerId: settings.providerId,
      protocol,
      apiKey: settings.apiKey,
    };
    try {
      if (protocol === TTS_PROTOCOLS.OPENAI) {
        const openAiVoice = voice || 'alloy';
        await callOpenAiTts({
          baseUrl: settings.baseUrl,
          apiKey: settings.apiKey,
          model: settings.model,
          text,
          voice: openAiVoice,
          speed,
          responseFormat: settings.responseFormat,
          outMp3Path: mp3Path,
          customHeaders: settings.customHeaders,
          abortSignal: effSignal,
          fetchImpl,
        });
      } else if (protocol === TTS_PROTOCOLS.FISH) {
        await callFishAudioTts({
          baseUrl: settings.baseUrl,
          apiKey: settings.apiKey,
          model: settings.model,
          text,
          voice,
          speed,
          outMp3Path: mp3Path,
          customHeaders: settings.customHeaders,
          abortSignal: effSignal,
          fetchImpl,
        });
      } else {
        await callMinimaxTts({
          endpoint: settings.ttsEndpoint,
          baseUrl: settings.baseUrl,
          apiKey: settings.apiKey,
          model: settings.model,
          text,
          voice,
          speed,
          emotion,
          outMp3Path: mp3Path,
          customHeaders: settings.customHeaders,
          abortSignal: effSignal,
          fetchImpl,
        });
      }
    } catch (err) {
      if (effSignal?.aborted) throw createAbortError();
      if (isAbortError(err, effSignal)) throw createAbortError();
      if (err?.name === 'TtsProviderError') throw err;
      throw createTtsProviderError({
        ...commonErrorMeta,
        status: 0,
        reason: err?.message || '未知错误',
        retryable: true,
      });
    }
    if (effSignal?.aborted) throw createAbortError();
    const size = await statSize(mp3Path);
    if (size <= 256) {
      throw createTtsProviderError({
        ...commonErrorMeta,
        status: 200,
        reason: `返回音频文件过小（${size} 字节），请检查模型与音色配置`,
        retryable: true,
      });
    }
    const dur = (await probeAudioDurationAsync(ffprobePath, mp3Path)) || baseDur;
    return {
      ok: true,
      ...commonReturn,
      audioPath: mp3Path,
      durationSec: dur,
      engineUsed: settings.model || protocol,
      fileSizeBytes: size,
    };
  }

  if (protocol === 'windows_tts_native') {
    if (effSignal?.aborted) throw createAbortError();
    const wavPath = path.join(outDir, `audio-${no}.wav`);
    try {
      await sapiImpl(text, wavPath, effSignal);
      if (effSignal?.aborted) throw createAbortError();
      let size = await statSize(wavPath);
      if (size > 512) {
        await trimTrailingSilenceWav(ffmpegPath, ffprobePath, wavPath, effSignal);
        size = await statSize(wavPath);
        const dur = (await probeAudioDurationAsync(ffprobePath, wavPath)) || baseDur;
        return {
          ok: true,
          ...commonReturn,
          protocol: 'windows_tts_native',
          audioPath: wavPath,
          durationSec: dur,
          engineUsed: 'windows-sapi-zh',
          fileSizeBytes: size,
        };
      }
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      if (!ffmpegPath) throw err;
    }
    if (effSignal?.aborted) throw createAbortError();
    const synthRes = await generateAudibleSynthTrack(ffmpegPath, wavPath, baseDur, index, effSignal);
    return {
      ...synthRes,
      ...commonReturn,
      protocol: 'windows_tts_native',
      engineUsed: 'ffmpeg-synth-pulse',
    };
  }

  // 显式免费 Edge TTS 通道：仅此分支允许失败后回落本机 Windows 语音
  if (effSignal?.aborted) throw createAbortError();
  const mp3Path = path.join(outDir, `audio-${no}.mp3`);
  const edgeVoice = resolveEdgeVoice(normShot, settings);
  const edgeRate = String(normShot.speechRate || '').trim() || speedToEdgeRate(speed);
  try {
    await edgeTtsImpl({
      text,
      voice: edgeVoice,
      rate: edgeRate,
      outMp3Path: mp3Path,
      abortSignal: effSignal,
    });
    if (effSignal?.aborted) throw createAbortError();
    const size = await statSize(mp3Path);
    if (size > 256) {
      const dur = (await probeAudioDurationAsync(ffprobePath, mp3Path)) || baseDur;
      return {
        ok: true,
        ...commonReturn,
        voiceId: edgeVoice,
        audioPath: mp3Path,
        durationSec: dur,
        engineUsed: 'edge-tts-free',
        fileSizeBytes: size,
      };
    }
  } catch (err) {
    if (isAbortError(err, effSignal)) throw createAbortError();
    // 显式选择 edge_tts_free 时才允许回落 Windows 本机语音
  }

  if (effSignal?.aborted) throw createAbortError();
  const wavPath = path.join(outDir, `audio-${no}.wav`);
  try {
    await sapiImpl(text, wavPath, effSignal);
    if (effSignal?.aborted) throw createAbortError();
    let size = await statSize(wavPath);
    if (size > 512) {
      await trimTrailingSilenceWav(ffmpegPath, ffprobePath, wavPath, effSignal);
      size = await statSize(wavPath);
      const dur = (await probeAudioDurationAsync(ffprobePath, wavPath)) || baseDur;
      return {
        ok: true,
        ...commonReturn,
        voiceId: 'windows-sapi-zh',
        audioPath: wavPath,
        durationSec: dur,
        engineUsed: 'windows-sapi-zh',
        fallbackFrom: 'edge-tts-free',
        fileSizeBytes: size,
      };
    }
  } catch (err) {
    if (isAbortError(err, effSignal)) throw createAbortError();
    if (!ffmpegPath) throw err;
  }

  if (effSignal?.aborted) throw createAbortError();
  const synthRes = await generateAudibleSynthTrack(ffmpegPath, wavPath, baseDur, index, effSignal);
  return {
    ...synthRes,
    ...commonReturn,
    voiceId: 'ffmpeg-synth-pulse',
    engineUsed: 'ffmpeg-synth-pulse',
    fallbackFrom: 'edge-tts-free',
  };
}

module.exports = {
  TTS_PROTOCOLS,
  TTS_PROTOCOL_LABELS,
  createAbortError,
  createTtsProviderError,
  probeAudioDuration,
  probeAudioDurationAsync,
  generateSilentWav,
  generateAudibleSynthTrack,
  speakWithWindowsSapi,
  speakBatchWithWindowsSapi,
  synthesizeShotsLocalBatch,
  callEdgeTtsFree,
  callOpenAiTts,
  callRemoteTts,
  callFishAudioTts,
  callMinimaxTts,
  resolveVoiceForShot,
  applyVoiceCastToShots,
  normalizeVoiceCast,
  synthesizeShotAudio,
};
