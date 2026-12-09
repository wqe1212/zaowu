'use strict';
/**
 * 造物 TTS 端到端验真脚本（模块一）：
 * - 从环境变量读取真实 TTS 配置，支持 openai_tts 与 fish_audio 双通道；
 * - 生成 MP3 到 outputs/tts-e2e/，校验文件大小与 ffprobe 时长；
 * - 任何失败返回非 0；全程不落盘、不打印 API Key。
 *
 * 用法（PowerShell，密钥只放环境变量，禁止写进脚本/配置）：
 *   $env:ZAOWU_TEST_TTS_BASE_URL="https://.../v1"
 *   $env:ZAOWU_TEST_TTS_API_KEY="<your-key>"
 *   $env:ZAOWU_TEST_TTS_VOICE_ID="<voice-or-reference-id>"
 *   $env:ZAOWU_TEST_TTS_PROTOCOL="openai_tts"   # 或 fish_audio
 *   $env:ZAOWU_TEST_TTS_MODEL="s3-pro-free"     # 可选
 *   node scripts/verify-tts-e2e.cjs
 */
const fs = require('fs');
const path = require('path');
const ffmpegFinder = require('../electron/services/ffmpeg-finder.cjs');
const ttsEngine = require('../electron/services/tts-engine.cjs');

const ROOT = path.resolve(__dirname, '..');
const OUTPUT_DIR = path.join(ROOT, 'outputs', 'tts-e2e');
const MIN_AUDIO_BYTES = 1024;
const MIN_DURATION_SEC = 0.3;
const DEFAULT_TEXT = '造物语音合成端到端校验：这是一段用于验证服务商音色与音频时长的中文样音。';

function env(name) {
  return String(process.env[name] || '').trim();
}

function maskKey(key) {
  return key ? '已配置（脚本不输出密钥）' : '未配置';
}

function redact(text, key) {
  let out = String(text || '');
  if (key && key.length >= 4) out = out.split(key).join('••••');
  return out;
}

function fail(message) {
  console.error(`[FAIL] ${message}`);
  process.exitCode = 1;
}

async function main() {
  const protocol = (env('ZAOWU_TEST_TTS_PROTOCOL') || 'openai_tts').toLowerCase();
  const baseUrl = env('ZAOWU_TEST_TTS_BASE_URL');
  const apiKey = env('ZAOWU_TEST_TTS_API_KEY');
  const voiceId = env('ZAOWU_TEST_TTS_VOICE_ID');
  const ffmpegPathOverride = env('ZAOWU_TEST_FFMPEG_PATH');
  const text = env('ZAOWU_TEST_TTS_TEXT') || DEFAULT_TEXT;

  if (!['openai_tts', 'fish_audio'].includes(protocol)) {
    fail(`不支持的 ZAOWU_TEST_TTS_PROTOCOL=${protocol}；本脚本首期仅支持 openai_tts / fish_audio。`);
    return;
  }
  if (!apiKey) {
    fail('缺少环境变量 ZAOWU_TEST_TTS_API_KEY（脚本不会读取或写入任何硬编码密钥）。');
    return;
  }
  if (!voiceId) {
    fail('缺少环境变量 ZAOWU_TEST_TTS_VOICE_ID（OpenAI voice 或 Fish reference_id）。');
    return;
  }
  if (protocol === 'openai_tts' && !baseUrl) {
    fail('openai_tts 需要 ZAOWU_TEST_TTS_BASE_URL（可填写 /v1 或完整 /v1/audio/speech 地址）。');
    return;
  }

  const model = env('ZAOWU_TEST_TTS_MODEL')
    || (protocol === 'fish_audio' ? 's3-pro-free' : 'tts-1');
  const speed = Number(env('ZAOWU_TEST_TTS_SPEED')) || 1;
  fs.mkdirSync(OUTPUT_DIR, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '').replace('T', '-');
  const outMp3Path = path.join(OUTPUT_DIR, `tts-e2e-${protocol}-${stamp}.mp3`);

  console.log('[INFO] 开始 TTS 端到端校验');
  console.log(`[INFO] protocol=${protocol} model=${model} voice=${voiceId} key=${maskKey(apiKey)}`);
  console.log(`[INFO] output=${outMp3Path}`);

  try {
    if (protocol === 'fish_audio') {
      await ttsEngine.callFishAudioTts({
        baseUrl,
        apiKey,
        model,
        text,
        voice: voiceId,
        speed,
        outMp3Path,
        abortSignal: AbortSignal.timeout(60000),
      });
    } else {
      await ttsEngine.callOpenAiTts({
        baseUrl,
        apiKey,
        model,
        text,
        voice: voiceId,
        speed,
        responseFormat: 'mp3',
        outMp3Path,
        abortSignal: AbortSignal.timeout(60000),
      });
    }

    const stat = fs.statSync(outMp3Path);
    if (!stat.isFile() || stat.size < MIN_AUDIO_BYTES) {
      fail(`生成的音频文件过小：${stat.size} 字节（期望 ≥ ${MIN_AUDIO_BYTES}）。`);
      return;
    }

    const ffInfo = await Promise.resolve(ffmpegFinder.detectFfmpeg(ffmpegPathOverride));
    if (!ffInfo?.ok || !ffInfo.ffprobePath) {
      fail(`未找到可用的 ffprobe，无法校验音频时长。${redact(ffInfo?.error || '', apiKey)}`);
      return;
    }
    const durationSec = await ttsEngine.probeAudioDurationAsync(ffInfo.ffprobePath, outMp3Path);
    if (!(durationSec >= MIN_DURATION_SEC)) {
      fail(`ffprobe 时长异常：${durationSec}s（期望 ≥ ${MIN_DURATION_SEC}s）。`);
      return;
    }

    console.log(`[OK] protocol=${protocol} file=${path.basename(outMp3Path)} size=${stat.size}B duration=${durationSec.toFixed(2)}s`);
  } catch (err) {
    const name = err?.name || 'Error';
    const status = err?.status ? ` status=${err.status}` : '';
    const retryable = err && Object.prototype.hasOwnProperty.call(err, 'retryable')
      ? ` retryable=${Boolean(err.retryable)}`
      : '';
    fail(`${name}${status}${retryable}: ${redact(err?.message || err, apiKey)}`);
  }
}

main().catch((err) => {
  fail(`未捕获异常：${redact(err?.message || err, env('ZAOWU_TEST_TTS_API_KEY'))}`);
});
