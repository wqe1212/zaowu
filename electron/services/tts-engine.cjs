'use strict';
/**
 * 真实中文语音合成引擎（M3）：
 * 1. 若模型中心配置了外部 TTS 模型（非内置默认值），优先调用 /v1/audio/speech；
 * 2. 默认直接通过 Windows 原生 System.Speech 合成清晰 WAV 中文语音（100% 离线可用，零外部依赖）；
 * 3. 无对白镜头利用 FFmpeg 生成严格对齐时长的静音音轨，保障拼接声画完全同步。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, execFileSync } = require('child_process');
const { normalizeShot } = require('../../shared/shot-normalizer.cjs');

const EDGE_TTS_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_TTS_CHROMIUM_VER = '130.0.2849.68';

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

/**
 * 轻量化 Microsoft Edge TTS (`edge-tts-free`) 原生 WebSocket 客户端（零外部 NPM 依赖，使用 Node 24 内置 WebSocket）。
 */
function callEdgeTtsFree({
  text,
  voice = 'zh-CN-XiaoxiaoNeural',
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
          settled = true;
          try { ws.close(); } catch {}
          if (chunks.length === 0) {
            reject(new Error('Edge TTS 未返回有效音频分片'));
            return;
          }
          fs.mkdirSync(path.dirname(outMp3Path), { recursive: true });
          fs.writeFileSync(outMp3Path, Buffer.concat(chunks));
          resolve(outMp3Path);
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

function probeAudioDuration(ffprobePath, audioPath) {
  if (!ffprobePath || !fs.existsSync(audioPath)) return 0;
  try {
    const out = execFileSync(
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

function generateSilentWav(ffmpegPath, outPath, durationSec = 3, abortSignal = null) {
  if (abortSignal?.aborted) throw createAbortError();
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  if (ffmpegPath) {
    execFileSync(
      ffmpegPath,
      ['-y', '-f', 'lavfi', '-i', 'anullsrc=r=24000:cl=mono', '-t', String(Math.max(0.5, durationSec)), '-c:a', 'pcm_s16le', outPath],
      { timeout: 15000, stdio: 'ignore' },
    );
    return { ok: true, audioPath: outPath, durationSec, engineUsed: 'silent' };
  }
  throw new Error('缺少 FFmpeg，无法生成空镜静音轨。');
}

function generateAudibleSynthTrack(ffmpegPath, outPath, durationSec = 4, index = 0, abortSignal = null) {
  if (abortSignal?.aborted) throw createAbortError();
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const dur = Math.max(1.5, Number(durationSec) || 4);
  if (!ffmpegPath) throw new Error('缺少 FFmpeg，无法合成兜底音轨。');
  const chordRoots = [220, 246.94, 261.63, 293.66];
  const root = chordRoots[index % chordRoots.length];
  const expr = `0.09*sin(2*PI*${root}*t)*(0.5+0.5*sin(2*PI*1.25*t))+0.05*sin(2*PI*${(root * 1.5).toFixed(2)}*t)+0.03*sin(2*PI*${(root * 2).toFixed(2)}*t)*exp(-3*mod(t,0.8))`;
  execFileSync(
    ffmpegPath,
    ['-y', '-f', 'lavfi', '-i', `aevalsrc=${expr}:s=24000:d=${dur.toFixed(2)}`, '-af', `afade=t=in:ss=0:d=0.08,afade=t=out:st=${Math.max(0.1, dur - 0.15).toFixed(2)}:d=0.15`, '-c:a', 'pcm_s16le', outPath],
    { timeout: 15000, stdio: 'ignore' },
  );
  return { ok: true, audioPath: outPath, durationSec: dur, engineUsed: 'ffmpeg-synth-pulse' };
}

function speakWithWindowsSapi(text, outWavPath, abortSignal = null) {
  if (abortSignal?.aborted) {
    return Promise.reject(createAbortError());
  }
  fs.mkdirSync(path.dirname(outWavPath), { recursive: true });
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

async function callRemoteTts({ baseUrl, apiKey, model, text, outMp3Path, abortSignal = null, signal = null, fetchImpl = globalThis.fetch }) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();
  const clean = String(baseUrl || '').trim().replace(/\/+$/, '');
  const endpoint = /\/v\d+(alpha\d*|beta\d*)?$/i.test(clean) ? `${clean}/audio/speech` : `${clean}/v1/audio/speech`;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, input: text, voice: 'alloy', response_format: 'mp3' }),
    signal: combineAbortSignal(30000, effSignal),
  });
  if (effSignal?.aborted) throw createAbortError();
  if (!res.ok) throw new Error(`远端 TTS 请求失败（HTTP ${res.status}）`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.mkdirSync(path.dirname(outMp3Path), { recursive: true });
  fs.writeFileSync(outMp3Path, buf);
  return outMp3Path;
}

async function synthesizeShotAudio({
  shot,
  index,
  outDir,
  providerConfig = {},
  ffmpegPath = '',
  ffprobePath = '',
  abortSignal = null,
  signal = null,
  fetchImpl = globalThis.fetch,
}) {
  const effSignal = abortSignal || signal || null;
  if (effSignal?.aborted) throw createAbortError();

  const normShot = normalizeShot(shot, index, index + 1);
  const text = String(normShot.narration || normShot.subtitle || '').trim();
  const baseDur = Math.max(2, Number(normShot.durationSec) || 5);
  const no = String(normShot.shotNo || index + 1).padStart(2, '0');

  if (!text) {
    const silentPath = path.join(outDir, `audio-${no}.wav`);
    return generateSilentWav(ffmpegPath, silentPath, baseDur, effSignal);
  }

  const ttsModel = String(providerConfig.ttsModel || 'edge-tts-free').trim();
  const wantEdgeFree = ttsModel === 'edge-tts-free';

  if (wantEdgeFree) {
    try {
      const mp3Path = path.join(outDir, `audio-${no}.mp3`);
      await callEdgeTtsFree({
        text,
        voice: shot?.voice || 'zh-CN-YunxiNeural',
        rate: shot?.speechRate || '+4%',
        outMp3Path: mp3Path,
        abortSignal: effSignal,
      });
      if (effSignal?.aborted) throw createAbortError();
      const dur = probeAudioDuration(ffprobePath, mp3Path) || baseDur;
      if (fs.existsSync(mp3Path) && fs.statSync(mp3Path).size > 256) {
        return { ok: true, shotNo: normShot.shotNo || index + 1, audioPath: mp3Path, durationSec: dur, engineUsed: 'edge-tts-free', text };
      }
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      // 断网或 Edge 远端拒绝时自动平滑降级到 Windows 本地中文语音
    }
  }

  const hasRemoteTts = Boolean(
    providerConfig.baseUrl && ttsModel && ttsModel !== 'edge-tts-free' && ttsModel !== 'windows-tts-native',
  );

  if (hasRemoteTts) {
    try {
      if (effSignal?.aborted) throw createAbortError();
      const mp3Path = path.join(outDir, `audio-${no}.mp3`);
      await callRemoteTts({
        baseUrl: providerConfig.baseUrl,
        apiKey: providerConfig.apiKey || '',
        model: ttsModel,
        text,
        outMp3Path: mp3Path,
        abortSignal: effSignal,
        fetchImpl,
      });
      if (effSignal?.aborted) throw createAbortError();
      const dur = probeAudioDuration(ffprobePath, mp3Path) || baseDur;
      if (fs.existsSync(mp3Path) && fs.statSync(mp3Path).size > 256) {
        return { ok: true, shotNo: normShot.shotNo || index + 1, audioPath: mp3Path, durationSec: dur, engineUsed: ttsModel, text };
      }
    } catch (err) {
      if (isAbortError(err, effSignal)) throw createAbortError();
      // 远端失败平滑降级到 Windows 本地中文语音，绝不卡死出片
    }
  }

  if (effSignal?.aborted) throw createAbortError();
  const wavPath = path.join(outDir, `audio-${no}.wav`);
  try {
    await speakWithWindowsSapi(text, wavPath, effSignal);
    if (effSignal?.aborted) throw createAbortError();
    const dur = probeAudioDuration(ffprobePath, wavPath) || baseDur;
    if (fs.existsSync(wavPath) && fs.statSync(wavPath).size > 512) {
      return {
        ok: true,
        shotNo: normShot.shotNo || index + 1,
        audioPath: wavPath,
        durationSec: dur,
        engineUsed: 'windows-sapi-zh',
        ...(wantEdgeFree ? { fallbackFrom: 'edge-tts-free' } : {}),
        text,
      };
    }
  } catch (err) {
    if (isAbortError(err, effSignal)) throw createAbortError();
    if (!ffmpegPath) throw err;
  }

  if (effSignal?.aborted) throw createAbortError();
  const synthRes = generateAudibleSynthTrack(ffmpegPath, wavPath, baseDur, index, effSignal);
  return {
    ...synthRes,
    shotNo: normShot.shotNo || index + 1,
    engineUsed: 'ffmpeg-synth-pulse',
    text,
  };
}

module.exports = {
  probeAudioDuration,
  generateSilentWav,
  generateAudibleSynthTrack,
  speakWithWindowsSapi,
  callEdgeTtsFree,
  synthesizeShotAudio,
};
