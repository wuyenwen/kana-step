#!/usr/bin/env node
/**
 * KanaStep Neural Japanese TTS Audio Generator
 *
 * Zero external npm dependencies (pure Node.js v22+ built-ins).
 * Multi-engine probe with automatic clock-skew calibration & seamless fallback:
 *   1. Primary:    Microsoft Edge ReadAloud Neural TTS (ja-JP-NanamiNeural + ja-JP-KeitaNeural)
 *   2. Fallback A: Google Translate Japanese TTS (natural Tokyo female voice)
 *   3. Fallback B: StreamElements Amazon Polly (Mizuki female + Takumi male)
 *
 * Output:
 *   - Female voice: audio/f/*.mp3 (104 unique kana + all unique words)
 *   - Male voice:   audio/m/*.mp3 (104 unique kana, when a male TTS engine is reachable)
 *   - Index file:   audio/audio-manifest.json
 *
 * Usage:
 *   node scripts/generate-audio.mjs              # Incremental generation (skips valid existing MP3s)
 *   node scripts/generate-audio.mjs --force      # Regenerate all MP3s
 *   node scripts/generate-audio.mjs --verify     # Verify existing MP3s & manifest only
 *   node scripts/generate-audio.mjs --male-words # Also generate male voice for words (optional)
 */

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DATA_DIR = path.join(ROOT_DIR, 'data');
const AUDIO_DIR = path.join(ROOT_DIR, 'audio');
const FEMALE_DIR = path.join(AUDIO_DIR, 'f');
const MALE_DIR = path.join(AUDIO_DIR, 'm');
const MANIFEST_PATH = path.join(AUDIO_DIR, 'audio-manifest.json');

const OUTPUT_FORMAT = 'audio-24khz-48kbitrate-mono-mp3';
const TRUSTED_CLIENT_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_HOST = 'speech.platform.bing.com';
const EDGE_PORT = 443;
const WIN_EPOCH = 11644473600n;

// Edge Chromium versions to try during probe (latest first)
const EDGE_VERSIONS = ['143.0.3650.75', '130.0.2849.68'];

// Prevent TTS from misreading isolated particle-ambiguous hiragana ("は" -> wa, "へ" -> e)
const KANA_TTS_OVERRIDES = {
  'は': 'ハ',
  'へ': 'ヘ'
};

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');
const VERIFY_ONLY = args.has('--verify');
const INCLUDE_MALE_WORDS = args.has('--male-words');
const MAX_RETRIES = 5;

let clockSkewSeconds = 0;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function randomHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function dateToEdgeTimestamp(date = new Date(Date.now() + clockSkewSeconds * 1000)) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${days[date.getUTCDay()]} ${months[date.getUTCMonth()]} ${pad(date.getUTCDate())} ` +
    `${date.getUTCFullYear()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} ` +
    `GMT+0000 (Coordinated Universal Time)`
  );
}

function generateSecMsGec() {
  const nowSec = BigInt(Math.floor(Date.now() / 1000 + clockSkewSeconds));
  let ticks = nowSec + WIN_EPOCH;
  ticks -= ticks % 300n;
  const ticks100ns = ticks * 10000000n;
  const strToHash = `${ticks100ns}${TRUSTED_CLIENT_TOKEN}`;
  return crypto.createHash('sha256').update(strToHash, 'ascii').digest('hex').toUpperCase();
}

function escapeXml(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function buildSsml(text, voiceSsmlName, rate = '+0%') {
  return (
    `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='ja-JP'>` +
    `<voice name='${voiceSsmlName}'>` +
    `<prosody pitch='+0Hz' rate='${rate}' volume='+0%'>${escapeXml(text)}</prosody>` +
    `</voice></speak>`
  );
}

function updateClockSkewFromDateHeader(dateStr, sourceLabel) {
  if (!dateStr) return false;
  const serverMs = Date.parse(dateStr.trim());
  if (Number.isNaN(serverMs)) return false;
  const newSkew = Math.round((serverMs - Date.now()) / 1000);
  if (Math.abs(newSkew - clockSkewSeconds) > 5) {
    clockSkewSeconds = newSkew;
    console.log(`[clock-skew] Calibrated clock skew = ${clockSkewSeconds}s from ${sourceLabel} (server Date: ${dateStr.trim()})`);
    return true;
  }
  return false;
}

/**
 * Calibrate UTC clock skew upfront via standard HTTPS Date header so Sec-MS-GEC
 * works even if the local machine date/time differs from server UTC time.
 */
async function calibrateClockSkew() {
  const probeUrls = [
    `https://${EDGE_HOST}/consumer/speech/synthesize/readaloud/voices/list?trustedclienttoken=${TRUSTED_CLIENT_TOKEN}`,
    'https://www.bing.com/',
    'https://www.google.com/'
  ];
  for (const url of probeUrls) {
    try {
      const res = await fetch(url, {
        method: 'HEAD',
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0'
        }
      });
      const dateHeader = res.headers.get('date');
      if (dateHeader) {
        updateClockSkewFromDateHeader(dateHeader, new URL(url).hostname);
        return;
      }
    } catch {
      // Try next probe URL
    }
  }
}

/**
 * Minimal RFC 6455 WebSocket client over Node.js TLS (zero external dependencies).
 */
function createWsFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf, 'utf8');
  const len = payload.length;
  const mask = crypto.randomBytes(4);

  let header;
  if (len < 126) {
    header = Buffer.alloc(6);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | len;
    mask.copy(header, 2);
  } else if (len < 65536) {
    header = Buffer.alloc(8);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
    mask.copy(header, 4);
  } else {
    header = Buffer.alloc(14);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
    mask.copy(header, 10);
  }

  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i++) {
    masked[i] = payload[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, masked]);
}

function synthesizeEdgeTts(text, voiceSsmlName, chromiumVersion = EDGE_VERSIONS[0], timeoutMs = 18000) {
  return new Promise((resolve, reject) => {
    const majorVer = chromiumVersion.split('.')[0];
    const secMsGecVersion = `1-${chromiumVersion}`;
    const connectionId = randomHex(16);
    const requestId = randomHex(16);
    const muid = randomHex(16).toUpperCase();
    const secMsGec = generateSecMsGec();
    const wsKey = crypto.randomBytes(16).toString('base64');

    const reqPath =
      `/consumer/speech/synthesize/readaloud/edge/v1` +
      `?TrustedClientToken=${TRUSTED_CLIENT_TOKEN}` +
      `&Sec-MS-GEC=${secMsGec}` +
      `&Sec-MS-GEC-Version=${secMsGecVersion}` +
      `&ConnectionId=${connectionId}`;

    let settled = false;
    let upgraded = false;
    let recvBuf = Buffer.alloc(0);
    let fragOpcode = 0;
    let fragChunks = [];
    const audioChunks = [];

    const socket = tls.connect({
      host: EDGE_HOST,
      port: EDGE_PORT,
      servername: EDGE_HOST,
      ALPNProtocols: ['http/1.1']
    });

    const timer = setTimeout(() => {
      fail(new Error(`Edge TTS timeout after ${timeoutMs}ms for "${text}"`));
    }, timeoutMs);

    function cleanup() {
      clearTimeout(timer);
      socket.removeAllListeners();
      if (!socket.destroyed) {
        socket.destroy();
      }
    }

    function done(buf) {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(buf);
    }

    function fail(err) {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    }

    socket.on('secureConnect', () => {
      const headers = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${EDGE_HOST}`,
        `Upgrade: websocket`,
        `Connection: Upgrade`,
        `Sec-WebSocket-Key: ${wsKey}`,
        `Sec-WebSocket-Version: 13`,
        `Pragma: no-cache`,
        `Cache-Control: no-cache`,
        `Origin: chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold`,
        `User-Agent: Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${majorVer}.0.0.0 Safari/537.36 Edg/${majorVer}.0.0.0`,
        `Accept-Encoding: gzip, deflate, br`,
        `Accept-Language: en-US,en;q=0.9`,
        `Cookie: muid=${muid}`,
        ``,
        ``
      ].join('\r\n');
      socket.write(headers);
    });

    function sendSynthesisRequest() {
      const timestamp = dateToEdgeTimestamp();
      const configMsg =
        `X-Timestamp:${timestamp}\r\n` +
        `Content-Type:application/json; charset=utf-8\r\n` +
        `Path:speech.config\r\n\r\n` +
        `{"context":{"synthesis":{"audio":{"metadataoptions":{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},"outputFormat":"${OUTPUT_FORMAT}"}}}}\r\n`;

      const ssml = buildSsml(text, voiceSsmlName, '+0%');
      const ssmlMsg =
        `X-RequestId:${requestId}\r\n` +
        `Content-Type:application/ssml+xml\r\n` +
        `X-Timestamp:${timestamp}Z\r\n` +
        `Path:ssml\r\n\r\n` +
        ssml;

      socket.write(createWsFrame(0x1, configMsg));
      socket.write(createWsFrame(0x1, ssmlMsg));
    }

    function handleMessage(opcode, payload) {
      if (opcode === 0x1) {
        const msg = payload.toString('utf8');
        if (msg.includes('Path:turn.end')) {
          const result = Buffer.concat(audioChunks);
          try {
            socket.write(createWsFrame(0x8, Buffer.alloc(0)));
          } catch {
            // Ignore close write errors
          }
          if (result.length === 0) {
            fail(new Error(`Empty audio returned for "${text}"`));
          } else {
            done(result);
          }
        }
      } else if (opcode === 0x2) {
        if (payload.length >= 2) {
          const headerLen = payload.readUInt16BE(0);
          if (payload.length >= 2 + headerLen) {
            const headerText = payload.subarray(2, 2 + headerLen).toString('utf8');
            if (headerText.includes('Path:audio')) {
              const audioData = payload.subarray(2 + headerLen);
              if (audioData.length > 0) {
                audioChunks.push(audioData);
              }
            }
          }
        }
      } else if (opcode === 0x8) {
        if (audioChunks.length > 0) {
          done(Buffer.concat(audioChunks));
        } else {
          fail(new Error(`WebSocket closed before audio finished for "${text}"`));
        }
      } else if (opcode === 0x9) {
        try {
          socket.write(createWsFrame(0xA, payload));
        } catch {
          // Ignore
        }
      }
    }

    function processWsFrames() {
      while (recvBuf.length >= 2) {
        const b0 = recvBuf[0];
        const b1 = recvBuf[1];
        const fin = (b0 & 0x80) !== 0;
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (recvBuf.length < offset + 2) return;
          payloadLen = recvBuf.readUInt16BE(offset);
          offset += 2;
        } else if (payloadLen === 127) {
          if (recvBuf.length < offset + 8) return;
          payloadLen = Number(recvBuf.readBigUInt64BE(offset));
          offset += 8;
        }

        let maskKey = null;
        if (masked) {
          if (recvBuf.length < offset + 4) return;
          maskKey = recvBuf.subarray(offset, offset + 4);
          offset += 4;
        }

        if (recvBuf.length < offset + payloadLen) return;

        let payload = recvBuf.subarray(offset, offset + payloadLen);
        recvBuf = recvBuf.subarray(offset + payloadLen);

        if (masked && maskKey) {
          const unmasked = Buffer.allocUnsafe(payloadLen);
          for (let i = 0; i < payloadLen; i++) {
            unmasked[i] = payload[i] ^ maskKey[i & 3];
          }
          payload = unmasked;
        }

        if (opcode >= 0x8) {
          handleMessage(opcode, payload);
          continue;
        }

        if (opcode !== 0) {
          fragOpcode = opcode;
          fragChunks = [payload];
        } else {
          fragChunks.push(payload);
        }

        if (fin) {
          const fullPayload = fragChunks.length === 1 ? fragChunks[0] : Buffer.concat(fragChunks);
          const msgOpcode = fragOpcode;
          fragOpcode = 0;
          fragChunks = [];
          handleMessage(msgOpcode, fullPayload);
        }
      }
    }

    socket.on('data', (chunk) => {
      recvBuf = Buffer.concat([recvBuf, chunk]);

      if (!upgraded) {
        const headerEnd = recvBuf.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;

        const headerStr = recvBuf.subarray(0, headerEnd).toString('utf8');
        recvBuf = recvBuf.subarray(headerEnd + 4);

        const lines = headerStr.split('\r\n');
        const statusLine = lines[0] || '';
        const statusMatch = statusLine.match(/HTTP\/1\.\d\s+(\d+)/);
        const statusCode = statusMatch ? Number(statusMatch[1]) : 0;

        if (statusCode !== 101) {
          const dateHeader = lines.find((l) => l.toLowerCase().startsWith('date:'));
          if (dateHeader) {
            updateClockSkewFromDateHeader(dateHeader.slice(5), 'edge-403-response');
          }
          const err = new Error(`WebSocket upgrade failed: HTTP ${statusCode} (${statusLine})`);
          err.statusCode = statusCode;
          fail(err);
          return;
        }

        upgraded = true;
        sendSynthesisRequest();
      }

      processWsFrames();
    });

    socket.on('error', (err) => fail(err));
    socket.on('close', () => {
      if (!settled) {
        if (audioChunks.length > 0) {
          done(Buffer.concat(audioChunks));
        } else {
          fail(new Error(`Socket closed prematurely for "${text}"`));
        }
      }
    });
  });
}

/**
 * Fallback A: Google Translate Japanese TTS (natural Tokyo female MP3)
 */
async function synthesizeGoogleTts(text, client = 'tw-ob', timeoutMs = 15000) {
  const url =
    `https://translate.google.com/translate_tts?ie=UTF-8&client=${encodeURIComponent(client)}` +
    `&tl=ja&ttsspeed=1&q=${encodeURIComponent(text)}`;

  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      'Referer': 'https://translate.google.com/',
      'Accept': 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8'
    }
  });

  if (!res.ok) {
    const err = new Error(`Google TTS HTTP ${res.status} (${res.statusText}) for "${text}"`);
    err.statusCode = res.status;
    throw err;
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (!isValidMp3Buffer(buf)) {
    throw new Error(`Google TTS invalid MP3 (len=${buf.length}, head=${buf.subarray(0, 4).toString('hex')})`);
  }
  return buf;
}

/**
 * Fallback B: StreamElements Amazon Polly (Mizuki female / Takumi male)
 */
async function synthesizePollyTts(text, pollyVoice = 'Mizuki', timeoutMs = 15000) {
  const url =
    `https://api.streamelements.com/kappa/v2/speech?voice=${encodeURIComponent(pollyVoice)}` +
    `&text=${encodeURIComponent(text)}`;

  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36',
      'Accept': 'audio/mpeg,audio/*;q=0.9,*/*;q=0.8'
    }
  });

  if (!res.ok) {
    const err = new Error(`Polly (${pollyVoice}) HTTP ${res.status} (${res.statusText}) for "${text}"`);
    err.statusCode = res.status;
    throw err;
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (!isValidMp3Buffer(buf)) {
    throw new Error(`Polly (${pollyVoice}) invalid MP3 (len=${buf.length}, head=${buf.subarray(0, 4).toString('hex')})`);
  }
  return buf;
}

function isValidMp3Buffer(buf) {
  if (!Buffer.isBuffer(buf) || buf.length <= 1024) return false;
  // ID3v2 tag header ("ID3")
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) return true;
  // MPEG Audio frame sync (11 set bits: 0xFF followed by 0xE0 mask, e.g. FF F3, FF FB, FF F2)
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return true;
  return false;
}

async function isValidMp3File(filePath) {
  try {
    const stat = await fs.stat(filePath);
    if (stat.size <= 1024) return { ok: false, size: stat.size, reason: 'size<=1KB' };
    const fh = await fs.open(filePath, 'r');
    const head = Buffer.alloc(16);
    await fh.read(head, 0, 16, 0);
    await fh.close();
    const hasId3 = head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33;
    const hasSync = head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
    if (!hasId3 && !hasSync) {
      return {
        ok: false,
        size: stat.size,
        reason: `invalid-header(${head.subarray(0, 4).toString('hex')})`
      };
    }
    return { ok: true, size: stat.size };
  } catch {
    return { ok: false, size: 0, reason: 'missing' };
  }
}

async function synthesizeWithRetry(engine, text) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    try {
      const buf = await engine.synthesize(text);
      if (!isValidMp3Buffer(buf)) {
        throw new Error(`Invalid MP3 buffer (len=${buf.length}, head=${buf.subarray(0, 4).toString('hex')})`);
      }
      return buf;
    } catch (err) {
      lastErr = err;
      const isRateLimit = err.statusCode === 429 || err.statusCode === 503;
      const delayMs = isRateLimit ? 1500 * attempt : 500 * attempt;
      await sleep(delayMs);
    }
  }
  throw lastErr;
}

/**
 * Probe available TTS engines with "あ" in priority order:
 *   Female: Edge NanamiNeural -> Google Translate TTS (Fallback A) -> Polly Mizuki (Fallback B)
 *   Male:   Edge KeitaNeural  -> Polly Takumi (Fallback B) -> null (female-only mode)
 */
async function probeEngines() {
  console.log('Calibrating UTC clock skew...');
  await calibrateClockSkew();

  let workingEdgeVersion = null;
  let femaleEngine = null;
  let maleEngine = null;

  // 1. Try Edge Neural TTS (Female + Male)
  const nanamiSsml = 'Microsoft Server Speech Text to Speech Voice (ja-JP, NanamiNeural)';
  const keitaSsml = 'Microsoft Server Speech Text to Speech Voice (ja-JP, KeitaNeural)';

  for (const ver of EDGE_VERSIONS) {
    try {
      console.log(`[probe] Edge Neural TTS (ja-JP-NanamiNeural, Edg/${ver})...`);
      // Allow 2 attempts per version so 403 Date-header skew correction takes effect immediately
      let probeBuf = null;
      for (let t = 1; t <= 2; t++) {
        try {
          probeBuf = await synthesizeEdgeTts('あ', nanamiSsml, ver);
          break;
        } catch (err) {
          if (t === 2) throw err;
          await sleep(300);
        }
      }
      if (!isValidMp3Buffer(probeBuf)) {
        throw new Error(`Invalid MP3 (${probeBuf?.length || 0} bytes)`);
      }
      workingEdgeVersion = ver;
      console.log(`  -> OK (${probeBuf.length} bytes, header=${probeBuf.subarray(0, 3).toString('hex')})`);
      femaleEngine = {
        id: 'female',
        label: '七海（女聲）',
        engine: 'ja-JP-NanamiNeural',
        concurrency: 4,
        delayMs: 40,
        synthesize: (text) => synthesizeEdgeTts(text, nanamiSsml, workingEdgeVersion)
      };
      break;
    } catch (err) {
      console.log(`  -> unavailable (${err.message})`);
    }
  }

  if (workingEdgeVersion) {
    try {
      console.log(`[probe] Edge Neural TTS (ja-JP-KeitaNeural, Edg/${workingEdgeVersion})...`);
      const probeBuf = await synthesizeEdgeTts('あ', keitaSsml, workingEdgeVersion);
      if (!isValidMp3Buffer(probeBuf)) {
        throw new Error(`Invalid MP3 (${probeBuf.length} bytes)`);
      }
      console.log(`  -> OK (${probeBuf.length} bytes, header=${probeBuf.subarray(0, 3).toString('hex')})`);
      maleEngine = {
        id: 'male',
        label: '慶太（男聲）',
        engine: 'ja-JP-KeitaNeural',
        concurrency: 4,
        delayMs: 40,
        synthesize: (text) => synthesizeEdgeTts(text, keitaSsml, workingEdgeVersion)
      };
    } catch (err) {
      console.log(`  -> unavailable (${err.message})`);
    }
  }

  // 2. Fallback A for Female: Google Translate Japanese TTS
  if (!femaleEngine) {
    for (const client of ['tw-ob', 'gtx']) {
      try {
        console.log(`[probe] Fallback A: Google Translate TTS (ja, client=${client})...`);
        const probeBuf = await synthesizeGoogleTts('あ', client);
        console.log(`  -> OK (${probeBuf.length} bytes, header=${probeBuf.subarray(0, 3).toString('hex')})`);
        femaleEngine = {
          id: 'female',
          label: '美咲（女聲）',
          engine: `google-translate-tts-ja-${client}`,
          concurrency: 3,
          delayMs: 120,
          synthesize: (text) => synthesizeGoogleTts(text, client)
        };
        break;
      } catch (err) {
        console.log(`  -> unavailable (${err.message})`);
      }
    }
  }

  // 3. Fallback B for Female (if Google also failed): StreamElements Polly Mizuki
  if (!femaleEngine) {
    try {
      console.log('[probe] Fallback B: StreamElements Amazon Polly (Mizuki female)...');
      const probeBuf = await synthesizePollyTts('あ', 'Mizuki');
      console.log(`  -> OK (${probeBuf.length} bytes, header=${probeBuf.subarray(0, 3).toString('hex')})`);
      femaleEngine = {
        id: 'female',
        label: '美月（女聲）',
        engine: 'amazon-polly-Mizuki',
        concurrency: 2,
        delayMs: 180,
        synthesize: (text) => synthesizePollyTts(text, 'Mizuki')
      };
    } catch (err) {
      console.log(`  -> unavailable (${err.message})`);
    }
  }

  // 4. Fallback B for Male (if Edge Keita unavailable): StreamElements Polly Takumi
  if (!maleEngine) {
    try {
      console.log('[probe] Fallback B: StreamElements Amazon Polly (Takumi male)...');
      const probeBuf = await synthesizePollyTts('あ', 'Takumi');
      console.log(`  -> OK (${probeBuf.length} bytes, header=${probeBuf.subarray(0, 3).toString('hex')})`);
      maleEngine = {
        id: 'male',
        label: '匠（男聲）',
        engine: 'amazon-polly-Takumi',
        concurrency: 2,
        delayMs: 180,
        synthesize: (text) => synthesizePollyTts(text, 'Takumi')
      };
    } catch (err) {
      console.log(`  -> unavailable (${err.message})`);
    }
  }

  if (!femaleEngine) {
    throw new Error('All Japanese TTS engines failed probe (Edge Neural, Google Translate TTS, StreamElements Polly).');
  }

  return { femaleEngine, maleEngine };
}

async function readJsonSafe(filePath, optional = false) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (optional && err.code === 'ENOENT') return null;
    throw err;
  }
}

async function collectAudioItems() {
  const kanaData = await readJsonSafe(path.join(DATA_DIR, 'kana-data.json'));
  const planData = await readJsonSafe(path.join(DATA_DIR, 'curriculum-plan.json'));
  const drillsData = await readJsonSafe(path.join(DATA_DIR, 'pronunciation-drills.json'), true);

  const hiraganaEntries = (kanaData.kana || []).filter((k) => k.script === 'hiragana');
  const kanaCharSet = new Set();
  const kanaItems = [];

  for (const item of hiraganaEntries) {
    kanaCharSet.add(item.char);
    if (item.pairChar) kanaCharSet.add(item.pairChar);

    const filename = `kana-${item.id}.mp3`;
    const ttsText = KANA_TTS_OVERRIDES[item.char] || item.char;
    kanaItems.push({
      id: item.id,
      char: item.char,
      pairChar: item.pairChar || null,
      ttsText,
      filename
    });
  }

  const wordOrder = [];
  const wordSeen = new Set();

  function addWord(rawWord) {
    const word = typeof rawWord === 'string' ? rawWord.trim() : '';
    if (!word) return;
    if (kanaCharSet.has(word)) return;
    if (wordSeen.has(word)) return;
    wordSeen.add(word);
    wordOrder.push(word);
  }

  for (const item of kanaData.kana || []) {
    if (item.exampleWord && item.exampleWord.word) {
      addWord(item.exampleWord.word);
    }
  }
  for (const day of planData.days || []) {
    for (const mw of day.miniWords || []) {
      if (mw && mw.word) addWord(mw.word);
    }
  }
  if (drillsData && Array.isArray(drillsData.drills)) {
    for (const drill of drillsData.drills) {
      for (const pw of drill.practiceWords || []) {
        if (pw && pw.word) addWord(pw.word);
      }
    }
  }

  const wordItems = wordOrder.map((word, idx) => ({
    word,
    ttsText: word,
    filename: `word-${String(idx + 1).padStart(3, '0')}.mp3`
  }));

  return {
    kanaItems,
    wordItems,
    hasDrillsFile: Boolean(drillsData)
  };
}

async function runVoiceBatch(voiceLabel, jobs, engine) {
  const pending = [];
  for (const job of jobs) {
    if (!FORCE) {
      const check = await isValidMp3File(job.outPath);
      if (check.ok) continue;
    }
    pending.push(job);
  }

  console.log(`\n[${voiceLabel}] Engine: ${engine.engine} | target=${jobs.length}, pending=${pending.length}, concurrency=${engine.concurrency}`);
  if (pending.length === 0) return [];

  let cursor = 0;
  let completed = 0;
  const failures = [];

  async function worker() {
    while (cursor < pending.length) {
      const idx = cursor++;
      const job = pending[idx];
      try {
        const buf = await synthesizeWithRetry(engine, job.ttsText);
        await fs.writeFile(job.outPath, buf);
      } catch (err) {
        failures.push({ job, error: err.message });
      }
      completed++;
      if (completed % 25 === 0 || completed === pending.length) {
        console.log(`  [${voiceLabel}] Progress: ${completed}/${pending.length} (failures: ${failures.length})`);
      }
      if (engine.delayMs > 0 && cursor < pending.length) {
        await sleep(engine.delayMs);
      }
    }
  }

  const workers = Array.from({ length: Math.min(engine.concurrency, pending.length) }, () => worker());
  await Promise.all(workers);
  return failures;
}

async function verifyOnlyMode() {
  const manifest = await readJsonSafe(MANIFEST_PATH);
  const checkedPaths = new Map();
  let femaleBytes = 0;
  let maleBytes = 0;
  let minBytes = Infinity;
  let maxBytes = 0;
  const invalid = [];

  for (const voiceKey of ['female', 'male']) {
    const map = manifest[voiceKey] || {};
    const uniqueRelPaths = new Set(Object.values(map));
    for (const relPath of uniqueRelPaths) {
      const absPath = path.resolve(ROOT_DIR, relPath);
      const check = await isValidMp3File(absPath);
      checkedPaths.set(relPath, check);
      if (!check.ok) {
        invalid.push({ voiceKey, relPath, reason: check.reason, size: check.size });
      } else {
        if (voiceKey === 'female') femaleBytes += check.size;
        else maleBytes += check.size;
        if (check.size < minBytes) minBytes = check.size;
        if (check.size > maxBytes) maxBytes = check.size;
      }
    }
  }

  const femaleUnique = new Set(Object.values(manifest.female || {})).size;
  const maleUnique = new Set(Object.values(manifest.male || {})).size;
  const totalBytes = femaleBytes + maleBytes;

  console.log('\n=== Verification Summary (--verify) ===');
  console.log(`Engines: ${JSON.stringify(manifest.voices)}`);
  console.log(`Female MP3s: ${femaleUnique} files (${(femaleBytes / 1048576).toFixed(2)} MB), keys=${Object.keys(manifest.female || {}).length}`);
  console.log(`Male MP3s:   ${maleUnique} files (${(maleBytes / 1048576).toFixed(2)} MB), keys=${Object.keys(manifest.male || {}).length}`);
  console.log(`Total MP3s:  ${femaleUnique + maleUnique} files (${(totalBytes / 1048576).toFixed(2)} MB)`);
  if (minBytes < Infinity) {
    console.log(`Size range:  ${minBytes} B .. ${maxBytes} B`);
  }

  if (invalid.length > 0) {
    console.error(`FAILED validation on ${invalid.length} files:`);
    for (const inv of invalid.slice(0, 20)) {
      console.error(`  - [${inv.voiceKey}] ${inv.relPath}: ${inv.reason} (size=${inv.size})`);
    }
    process.exitCode = 1;
  } else {
    console.log('ALL MP3 files passed existence, >1KB size, and MP3 header checks!');
  }
}

async function main() {
  if (VERIFY_ONLY) {
    await verifyOnlyMode();
    return;
  }

  const { kanaItems, wordItems, hasDrillsFile } = await collectAudioItems();

  console.log('=== KanaStep Natural Japanese Audio Generator ===');
  console.log(`Unique kana sounds: ${kanaItems.length} (208 hiragana+katakana keys)`);
  console.log(`Unique multi-char words: ${wordItems.length} (drills included: ${hasDrillsFile})`);

  const { femaleEngine, maleEngine } = await probeEngines();
  console.log(`\nSelected Female Engine: ${femaleEngine.engine} (${femaleEngine.label})`);
  console.log(`Selected Male Engine:   ${maleEngine ? `${maleEngine.engine} (${maleEngine.label})` : 'NONE (female-only mode)'}`);

  await fs.mkdir(FEMALE_DIR, { recursive: true });
  if (maleEngine) {
    await fs.mkdir(MALE_DIR, { recursive: true });
  }

  const femaleJobs = [
    ...kanaItems.map((k) => ({
      label: `f:${k.char}`,
      ttsText: k.ttsText,
      outPath: path.join(FEMALE_DIR, k.filename),
      relPath: `./audio/f/${k.filename}`
    })),
    ...wordItems.map((w) => ({
      label: `f:${w.word}`,
      ttsText: w.ttsText,
      outPath: path.join(FEMALE_DIR, w.filename),
      relPath: `./audio/f/${w.filename}`
    }))
  ];

  const maleJobs = maleEngine
    ? [
        ...kanaItems.map((k) => ({
          label: `m:${k.char}`,
          ttsText: k.ttsText,
          outPath: path.join(MALE_DIR, k.filename),
          relPath: `./audio/m/${k.filename}`
        })),
        ...(INCLUDE_MALE_WORDS
          ? wordItems.map((w) => ({
              label: `m:${w.word}`,
              ttsText: w.ttsText,
              outPath: path.join(MALE_DIR, w.filename),
              relPath: `./audio/m/${w.filename}`
            }))
          : [])
      ]
    : [];

  const femaleFailures = await runVoiceBatch('female', femaleJobs, femaleEngine);
  if (femaleFailures.length > 0) {
    console.error(`Female batch had ${femaleFailures.length} failures:`);
    for (const f of femaleFailures.slice(0, 15)) {
      console.error(`  - ${f.job.label}: ${f.error}`);
    }
    process.exitCode = 1;
    return;
  }

  let maleReady = Boolean(maleEngine);
  if (maleEngine && maleJobs.length > 0) {
    const maleFailures = await runVoiceBatch('male', maleJobs, maleEngine);
    if (maleFailures.length > 0) {
      console.error(`Male batch had ${maleFailures.length} failures:`);
      for (const f of maleFailures.slice(0, 15)) {
        console.error(`  - ${f.job.label}: ${f.error}`);
      }
      maleReady = false;
    }
  }

  // Verify every generated file before adding to manifest (never write broken paths!)
  const validFemalePaths = new Set();
  const validMalePaths = new Set();
  let femaleBytes = 0;
  let maleBytes = 0;
  let minBytes = Infinity;
  let maxBytes = 0;
  const invalidFiles = [];

  for (const job of femaleJobs) {
    const check = await isValidMp3File(job.outPath);
    if (check.ok) {
      validFemalePaths.add(job.relPath);
      femaleBytes += check.size;
      if (check.size < minBytes) minBytes = check.size;
      if (check.size > maxBytes) maxBytes = check.size;
    } else {
      invalidFiles.push({ label: job.label, path: job.relPath, reason: check.reason, size: check.size });
    }
  }

  if (maleReady) {
    for (const job of maleJobs) {
      const check = await isValidMp3File(job.outPath);
      if (check.ok) {
        validMalePaths.add(job.relPath);
        maleBytes += check.size;
        if (check.size < minBytes) minBytes = check.size;
        if (check.size > maxBytes) maxBytes = check.size;
      } else {
        invalidFiles.push({ label: job.label, path: job.relPath, reason: check.reason, size: check.size });
      }
    }
  }

  // Build audio-manifest.json strictly referencing verified existing MP3s
  const manifest = {
    version: '1.0.0',
    voices: {
      female: {
        id: 'female',
        label: femaleEngine.label,
        engine: femaleEngine.engine
      }
    },
    female: {},
    male: {}
  };

  if (maleReady && validMalePaths.size > 0) {
    manifest.voices.male = {
      id: 'male',
      label: maleEngine.label,
      engine: maleEngine.engine
    };
  }

  for (const k of kanaItems) {
    const fRel = `./audio/f/${k.filename}`;
    if (validFemalePaths.has(fRel)) {
      manifest.female[k.char] = fRel;
      if (k.pairChar) manifest.female[k.pairChar] = fRel;
    }
    if (maleReady) {
      const mRel = `./audio/m/${k.filename}`;
      if (validMalePaths.has(mRel)) {
        manifest.male[k.char] = mRel;
        if (k.pairChar) manifest.male[k.pairChar] = mRel;
      }
    }
  }

  for (const w of wordItems) {
    const fRel = `./audio/f/${w.filename}`;
    if (validFemalePaths.has(fRel)) {
      manifest.female[w.word] = fRel;
    }
    if (maleReady && INCLUDE_MALE_WORDS) {
      const mRel = `./audio/m/${w.filename}`;
      if (validMalePaths.has(mRel)) {
        manifest.male[w.word] = mRel;
      }
    }
  }

  await fs.writeFile(MANIFEST_PATH, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`\nWrote manifest: ${MANIFEST_PATH}`);

  const totalCount = validFemalePaths.size + validMalePaths.size;
  const totalBytes = femaleBytes + maleBytes;
  console.log('\n=== Verification Summary ===');
  console.log(`Active Voices: ${JSON.stringify(manifest.voices)}`);
  console.log(`Female MP3s (audio/f): ${validFemalePaths.size} files (${(femaleBytes / 1048576).toFixed(2)} MB), manifest keys: ${Object.keys(manifest.female).length}`);
  console.log(`Male MP3s   (audio/m): ${validMalePaths.size} files (${(maleBytes / 1048576).toFixed(2)} MB), manifest keys: ${Object.keys(manifest.male).length}`);
  console.log(`Total valid MP3s:      ${totalCount} files (${(totalBytes / 1048576).toFixed(2)} MB)`);
  if (totalCount > 0) {
    console.log(`File size range:       ${minBytes} B .. ${maxBytes} B`);
  }

  if (invalidFiles.length > 0) {
    console.error(`FAILED validation on ${invalidFiles.length} files:`);
    for (const inv of invalidFiles.slice(0, 20)) {
      console.error(`  - ${inv.label} (${inv.path}): ${inv.reason} (size=${inv.size})`);
    }
    process.exitCode = 1;
  } else {
    console.log('ALL MP3 files passed existence, >1KB size, and MP3 header checks!');
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exitCode = 1;
});
