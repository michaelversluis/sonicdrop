import {
  PROFILES,
  PAYLOAD_TYPES,
  packFilePayload,
  buildFrame,
  unlockEncryptedPacket,
  estimateTransmissionStats,
  modulateFrame,
  SonicDemodulator,
  MultiBandDemodulator,
  encodeWav,
  simulateAcousticChannel,
  generateRoomCode,
} from './modem.js';
import { renderQrSvg } from './qr.js';

const te = new TextEncoder();

// ============================================================================
// PRESETS FOR REAL-WORLD & 1-CLICK DEMOS
// ============================================================================

const DEMO_PRESETS = {
  env: {
    type: 'text',
    value: 'API_ENDPOINT=https://api.example.internal\nSERVICE_TOKEN=tok_demo_84f92a7c11\nWEBHOOK_SIGNING=whsec_demo_49b10e',
  },
  wifi: {
    type: 'text',
    value: 'WIFI:T:WPA;S:StudioAirGap;P:4c0ust1c-M0d3m!26;;',
  },
  secret: {
    type: 'text',
    value: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI-SONICDROP-AIRGAP-2026',
  },
  manifesto: {
    type: 'text',
    value: 'Encrypted AirDrop over sound waves — zero Wi-Fi, zero Bluetooth, zero servers. 🔊⚡',
  },
  svg: {
    type: 'file',
    filename: 'sonicdrop-badge.svg',
    mime: 'image/svg+xml',
    data: te.encode(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#07090d"/><circle cx="32" cy="32" r="22" fill="none" stroke="#00f5c4" stroke-width="3"/><circle cx="32" cy="32" r="12" fill="none" stroke="#ffb020" stroke-width="3"/><circle cx="32" cy="32" r="4" fill="#00f5c4"/></svg>'
    ),
  },
};

// ============================================================================
// APPLICATION STATE
// ============================================================================

const state = {
  profileId: 'SONIC',
  autoBand: true,
  autoBurn: true,
  loopMode: false,
  loopTimer: null,
  audioCtx: null,
  analyser: null,
  micStream: null,
  micSource: null,
  micProcessor: null,
  micArmed: false,
  transmitting: false,
  txSourceNode: null,
  txCancelToken: 0,
  demod: null,
  attachedFile: null,
  rxStateLabel: 'IDLE',
  toneEnergyLow: new Float32Array(16),
  toneEnergyHigh: new Float32Array(16),
  syncEnergy: [0, 0],
  activeLowBin: -1,
  activeHighBin: -1,
  lastSnrDb: 0,
  lastRepaired: 0,
  decodedCount: 0,
  liveOscBuffer: new Float32Array(512),
  pingHideTimer: null,
};

const $ = (id) => document.getElementById(id);

const els = {
  profileBtns: Array.from(document.querySelectorAll('.profile-btn')),
  sampleRateReadout: $('sampleRateReadout'),
  bandReadout: $('bandReadout'),
  pairPhoneBtn: $('pairPhoneBtn'),
  pairDialog: $('pairDialog'),
  pairQrWrap: $('pairQrWrap'),
  pairUrlNote: $('pairUrlNote'),
  stateBadge: $('stateBadge'),
  stateText: $('stateText'),
  snrReadout: $('snrReadout'),
  eccReadout: $('eccReadout'),
  eccMetricWrap: $('eccMetricWrap'),
  liveStatusSr: $('liveStatusSr'),
  waterfallCanvas: $('waterfallCanvas'),
  matrixCanvas: $('matrixCanvas'),

  // TX
  presetBtns: Array.from(document.querySelectorAll('[data-preset]')),
  dropzone: $('txDropzone'),
  payloadInput: $('payloadInput'),
  fileInput: $('fileInput'),
  attachFileBtn: $('attachFileBtn'),
  attachedFilePill: $('attachedFilePill'),
  attachedFileName: $('attachedFileName'),
  clearFileBtn: $('clearFileBtn'),
  packetStats: $('packetStats'),
  txCryptoBar: $('txCryptoBar'),
  txCryptoPill: $('txCryptoPill'),
  txPassphrase: $('txPassphrase'),
  genRoomCodeBtn: $('genRoomCodeBtn'),
  toggleTxPassBtn: $('toggleTxPassBtn'),
  txBtn: $('txBtn'),
  virtualAirBtn: $('virtualAirBtn'),
  pingBtn: $('pingBtn'),
  loopToggleBtn: $('loopToggleBtn'),
  exportWavBtn: $('exportWavBtn'),
  txProgress: $('txProgress'),
  txProgressLabel: $('txProgressLabel'),
  txProgressPct: $('txProgressPct'),

  // Virtual Air Simulator sliders
  simNoise: $('simNoise'),
  simNoiseVal: $('simNoiseVal'),
  simEcho: $('simEcho'),
  simEchoVal: $('simEchoVal'),
  simClaps: $('simClaps'),
  simClapsVal: $('simClapsVal'),
  simDrift: $('simDrift'),
  simDriftVal: $('simDriftVal'),

  // RX
  autoBandBtn: $('autoBandBtn'),
  autoBurnBtn: $('autoBurnBtn'),
  micBtn: $('micBtn'),
  decodeWavBtn: $('decodeWavBtn'),
  wavFileInput: $('wavFileInput'),
  micMeter: $('micMeter'),
  micMeterFill: $('micMeterFill'),
  micMeterStatus: $('micMeterStatus'),
  rxCryptoBar: $('rxCryptoBar'),
  rxCryptoPill: $('rxCryptoPill'),
  rxPassphrase: $('rxPassphrase'),
  pingBanner: $('pingBanner'),
  rxProgress: $('rxProgress'),
  rxProgressLabel: $('rxProgressLabel'),
  rxProgressPct: $('rxProgressPct'),
  liveStreamBox: $('liveStreamBox'),
  inboxList: $('inboxList'),
  inboxEmpty: $('inboxEmpty'),
};

// ============================================================================
// AUDIO CONTEXT & DEMODULATOR SETUP (AUTO-BAND + SINGLE-BAND)
// ============================================================================

function ensureAudioContext() {
  if (!state.audioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    state.audioCtx = new AudioCtx();
    state.analyser = state.audioCtx.createAnalyser();
    state.analyser.fftSize = 2048;
    state.analyser.smoothingTimeConstant = 0.25;
    els.sampleRateReadout.textContent = `${(state.audioCtx.sampleRate / 1000).toFixed(1)} kHz`;
  }
  if (state.audioCtx.state === 'suspended') {
    state.audioCtx.resume();
  }
  return state.audioCtx;
}

function buildDemodCallbacks() {
  return {
    getPassphrase: () => els.rxPassphrase.value,
    onAutoProfile: (detectedId) => {
      if (detectedId && detectedId !== state.profileId) {
        selectProfile(detectedId, { keepDemod: true });
      }
    },
    onAudioLevel: ({ dbfs, status }) => {
      if (!state.micArmed) return;
      const pct = Math.max(2, Math.min(100, ((dbfs + 60) / 56) * 100));
      const color = status === 'CLIPPING' ? '#ff4757' : status === 'QUIET' ? '#58667d' : 'var(--accent)';
      els.micMeterFill.style.setProperty('--mic-pct', `${pct.toFixed(0)}%`);
      els.micMeterFill.style.setProperty('--mic-color', color);
      els.micMeterStatus.textContent = `${dbfs.toFixed(0)} dBFS · ${status}`;
    },
    onSyncTelemetry: ({ e0, e1 }) => {
      state.syncEnergy[0] = Math.max(state.syncEnergy[0] * 0.7, Math.min(1, Math.sqrt(e0) * 6));
      state.syncEnergy[1] = Math.max(state.syncEnergy[1] * 0.7, Math.min(1, Math.sqrt(e1) * 6));
    },
    onLock: ({ corr, profile }) => {
      setHudState('LOCKED', `${profile} LOCK (${(corr * 100).toFixed(0)}%)`);
      els.rxProgressLabel.textContent = `${profile} preamble locked · Decoding RS(8,4) header...`;
      els.rxProgress.value = 0.05;
      els.rxProgressPct.textContent = '5%';
    },
    onHeader: ({ bodyWithCrcLen, etaSec, headerRepaired, type }) => {
      state.lastRepaired = headerRepaired;
      updateEccMetric(headerRepaired);
      const kind = type === PAYLOAD_TYPES.PING ? 'RANGE PING' : `${bodyWithCrcLen}B`;
      setHudState('LOCKED', `RECEIVING ${kind} · ETA ${etaSec.toFixed(1)}s`);
      els.rxProgressLabel.textContent = `Receiving ${kind} (ETA ${etaSec.toFixed(1)}s)...`;
      if (type !== PAYLOAD_TYPES.PING) {
        els.liveStreamBox.hidden = false;
        els.liveStreamBox.textContent = 'Listening for RS(32,24) blocks...';
      }
    },
    onSymbol: ({ low, high, lowPowers, highPowers, snrDb }) => {
      state.activeLowBin = low;
      state.activeHighBin = high;
      state.lastSnrDb = snrDb;
      els.snrReadout.textContent = `${snrDb.toFixed(1)} dB`;

      const maxLow = Math.max(1e-9, ...lowPowers);
      for (let i = 0; i < 16; i++) {
        state.toneEnergyLow[i] = Math.sqrt(lowPowers[i] / maxLow);
      }
      if (highPowers) {
        const maxHigh = Math.max(1e-9, ...highPowers);
        for (let i = 0; i < 16; i++) {
          state.toneEnergyHigh[i] = Math.sqrt(highPowers[i] / maxHigh);
        }
      } else {
        state.toneEnergyHigh.fill(0);
      }
    },
    onProgress: ({ progress, repairedBytes, previewText }) => {
      const pct = Math.round(progress * 100);
      els.rxProgress.value = progress;
      els.rxProgressPct.textContent = `${pct}%`;
      if (repairedBytes > 0) updateEccMetric(repairedBytes);
      if (previewText) {
        els.liveStreamBox.hidden = false;
        els.liveStreamBox.textContent = previewText + '▌';
      }
    },
    onAbort: (reason) => {
      els.rxProgressLabel.textContent = `Frame rejected (${reason}) · Listening`;
      els.rxProgress.value = 0;
      els.rxProgressPct.textContent = '0%';
      els.liveStreamBox.hidden = true;
      setHudState(state.micArmed ? 'LISTENING' : 'IDLE', state.micArmed ? listenBannerText() : 'IDLE');
    },
    onPacket: (pkt) => {
      els.rxProgress.value = pkt.ok ? 1 : 0;
      els.rxProgressPct.textContent = pkt.ok ? '100%' : 'ERR';
      els.liveStreamBox.hidden = true;
      updateEccMetric(pkt.repairedBytes);

      if (pkt.type === PAYLOAD_TYPES.PING && pkt.ok) {
        showPingBanner(`✓ ACOUSTIC LINK STRONG (${pkt.profile}) · ${pkt.avgSnrDb.toFixed(1)} dB SNR · READY FOR DATA`);
        els.rxProgressLabel.textContent = `Range Ping OK (${pkt.profile} · ${pkt.avgSnrDb.toFixed(1)} dB SNR)`;
        setHudState(state.micArmed ? 'LISTENING' : 'VERIFIED', `PING OK · ${pkt.avgSnrDb.toFixed(1)} dB`);
        return;
      }

      els.rxProgressLabel.textContent = pkt.ok
        ? `Verified packet (${pkt.bytes.length} B · ${pkt.repairedBytes} B RS-repaired)`
        : 'CRC-16 mismatch (noise exceeded RS limit)';
      addDecodedCard(pkt);
      setHudState(
        state.micArmed ? 'LISTENING' : (pkt.ok ? 'VERIFIED' : 'IDLE'),
        state.micArmed ? listenBannerText() : (pkt.ok ? 'PACKET VERIFIED · CRC-16 OK' : 'CRC MISMATCH')
      );
      els.liveStatusSr.textContent = pkt.ok
        ? `SonicDrop decoded verified message (${pkt.bytes.length} bytes)`
        : 'SonicDrop frame failed CRC check';
    },
  };
}

function listenBannerText() {
  return state.autoBand ? 'LISTENING · AUTO-BAND (ALL 4)' : `LISTENING · ${state.profileId}`;
}

function createDemodulator(sampleRate, forceSingleProfile = null) {
  const cb = buildDemodCallbacks();
  if (forceSingleProfile) {
    return new SonicDemodulator(forceSingleProfile, sampleRate, cb);
  }
  return state.autoBand
    ? new MultiBandDemodulator(sampleRate, cb)
    : new SonicDemodulator(state.profileId, sampleRate, cb);
}

function showPingBanner(msg) {
  clearTimeout(state.pingHideTimer);
  els.pingBanner.textContent = msg;
  els.pingBanner.hidden = false;
  state.pingHideTimer = setTimeout(() => {
    els.pingBanner.hidden = true;
  }, 6000);
}

function setHudState(badgeState, text) {
  state.rxStateLabel = badgeState;
  els.stateBadge.dataset.state = badgeState;
  els.stateText.textContent = text;
}

function updateEccMetric(repaired) {
  state.lastRepaired = repaired;
  els.eccReadout.textContent = `${repaired} B`;
  els.eccMetricWrap.classList.toggle('ecc-hit', repaired > 0);
}

// ============================================================================
// PAYLOAD PREPARATION & PACKET STATS
// ============================================================================

async function prepareCurrentFrame() {
  const passphrase = els.txPassphrase.value;
  if (state.attachedFile) {
    const packed = packFilePayload(
      state.attachedFile.filename,
      state.attachedFile.mime,
      state.attachedFile.data
    );
    return buildFrame({ type: PAYLOAD_TYPES.FILE, payloadBytes: packed, compress: true, passphrase });
  }
  const text = els.payloadInput.value.trim();
  if (!text) throw new Error('Enter a message or drop a small file first.');
  return buildFrame({ type: PAYLOAD_TYPES.TEXT, payloadBytes: te.encode(text), compress: true, passphrase });
}

let statsTimer = null;
function schedulePacketStatsUpdate() {
  clearTimeout(statsTimer);
  statsTimer = setTimeout(updatePacketStats, 60);
}

async function updatePacketStats() {
  try {
    const hasContent = Boolean(state.attachedFile || els.payloadInput.value.trim());
    if (!hasContent) {
      els.packetStats.textContent = 'Ready · Max ~8 KB';
      return;
    }
    const frame = await prepareCurrentFrame();
    const est = estimateTransmissionStats(frame.totalWireBytes, state.profileId);
    const compTag = frame.compressed ? ' · Deflate' : '';
    const encTag = frame.encrypted ? ' · 🔒 AES-256-GCM' : '';
    els.packetStats.textContent =
      `${frame.rawLength}B -> ${frame.totalWireBytes}B wire${compTag}${encTag} · ${est.durationSec.toFixed(1)}s`;
  } catch (err) {
    els.packetStats.textContent = err.message;
  }
}

// ============================================================================
// TRANSMIT OVER SPEAKER (INCLUDING LOOP CAROUSEL & ACOUSTIC RANGE PING!)
// ============================================================================

async function playFrameOverSpeaker(frame, labelPrefix = 'Transmitting') {
  const ctx = ensureAudioContext();
  const mod = modulateFrame(frame.wire, state.profileId, ctx.sampleRate);

  const audioBuffer = ctx.createBuffer(1, mod.pcm.length, ctx.sampleRate);
  audioBuffer.copyToChannel(mod.pcm, 0);

  const src = ctx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(state.analyser);
  src.connect(ctx.destination);

  const token = ++state.txCancelToken;
  state.transmitting = true;
  state.txSourceNode = src;
  els.txBtn.textContent = state.loopMode ? '■ STOP LOOP BROADCAST' : '■ STOP TRANSMISSION';
  setHudState('TRANSMITTING', `TX ${state.profileId} · ${mod.durationSec.toFixed(1)}s`);
  els.txProgressLabel.textContent = `${labelPrefix} ${frame.totalWireBytes} wire bytes (${state.profileId})...`;

  const startTime = ctx.currentTime;
  src.start();

  const p = PROFILES[state.profileId];
  const symSec = p.symbolMs / 1000;
  const leadSec = 0.08;

  const tickTx = () => {
    if (!state.transmitting || state.txCancelToken !== token) return;
    const elapsed = ctx.currentTime - startTime;
    const frac = Math.max(0, Math.min(1, elapsed / mod.durationSec));
    els.txProgress.value = frac;
    els.txProgressPct.textContent = `${Math.round(frac * 100)}%`;

    const symIdx = Math.floor((elapsed - leadSec) / symSec);
    state.toneEnergyLow.fill(0);
    state.toneEnergyHigh.fill(0);
    if (symIdx >= 0 && symIdx < p.preamblePattern.length) {
      const bit = p.preamblePattern[symIdx];
      state.syncEnergy[0] = bit > 0 ? 1 : 0;
      state.syncEnergy[1] = bit < 0 ? 1 : 0;
      state.activeLowBin = -1;
      state.activeHighBin = -1;
    } else if (symIdx >= p.preamblePattern.length) {
      const dataIdx = symIdx - p.preamblePattern.length;
      if (p.dualTone && dataIdx < frame.wire.length) {
        const b = frame.wire[dataIdx];
        state.activeLowBin = b & 0x0f;
        state.activeHighBin = (b >> 4) & 0x0f;
        state.toneEnergyLow[state.activeLowBin] = 1;
        state.toneEnergyHigh[state.activeHighBin] = 1;
      } else if (!p.dualTone) {
        const byteIdx = dataIdx >> 1;
        if (byteIdx < frame.wire.length) {
          const b = frame.wire[byteIdx];
          state.activeLowBin = dataIdx % 2 === 0 ? (b >> 4) & 0x0f : b & 0x0f;
          state.activeHighBin = -1;
          state.toneEnergyLow[state.activeLowBin] = 1;
        }
      }
    }

    if (frac < 1) requestAnimationFrame(tickTx);
  };
  requestAnimationFrame(tickTx);

  return new Promise((resolve) => {
    src.onended = () => {
      if (state.txCancelToken !== token) return resolve(false);
      state.transmitting = false;
      state.txSourceNode = null;
      els.txProgress.value = 1;
      els.txProgressPct.textContent = '100%';
      state.activeLowBin = -1;
      state.activeHighBin = -1;
      els.txBtn.textContent = '▶ TRANSMIT OVER SPEAKER';
      els.txProgressLabel.textContent = `Transmitted ${frame.totalWireBytes} B (${mod.durationSec.toFixed(2)}s)`;
      setHudState(state.micArmed ? 'LISTENING' : 'IDLE', state.micArmed ? listenBannerText() : 'TX COMPLETE');
      resolve(true);
    };
  });
}

async function transmitOverSpeaker() {
  if (state.transmitting || state.loopTimer) {
    stopTransmission();
    return;
  }
  let frame;
  try {
    frame = await prepareCurrentFrame();
  } catch (err) {
    els.txProgressLabel.textContent = err.message;
    return;
  }

  const finished = await playFrameOverSpeaker(frame, state.loopMode ? 'Loop broadcasting' : 'Transmitting');
  if (finished && state.loopMode) {
    els.txProgressLabel.textContent = 'Carousel pause (1.2s before next loop)...';
    els.txBtn.textContent = '■ STOP LOOP BROADCAST';
    state.loopTimer = setTimeout(() => {
      state.loopTimer = null;
      if (state.loopMode) transmitOverSpeaker();
    }, 1200);
  }
}

async function sendRangePing() {
  if (state.transmitting || state.loopTimer) stopTransmission();
  const prevLoop = state.loopMode;
  state.loopMode = false;
  const pingFrame = await buildFrame({
    type: PAYLOAD_TYPES.PING,
    payloadBytes: te.encode('PING'),
    compress: false,
    passphrase: '',
  });
  await playFrameOverSpeaker(pingFrame, 'Range Ping');
  state.loopMode = prevLoop;
}

function stopTransmission() {
  clearTimeout(state.loopTimer);
  state.loopTimer = null;
  state.txCancelToken++;
  if (state.txSourceNode) {
    try { state.txSourceNode.stop(); } catch {}
    state.txSourceNode = null;
  }
  state.transmitting = false;
  els.txBtn.textContent = '▶ TRANSMIT OVER SPEAKER';
  els.txProgressLabel.textContent = 'Transmission stopped';
  setHudState(state.micArmed ? 'LISTENING' : 'IDLE', state.micArmed ? listenBannerText() : 'IDLE');
}

// ============================================================================
// VIRTUAL AIR TEST (Full DSP Mod -> Realistic Room Channel -> Real Demod!)
// ============================================================================

async function runVirtualAirTest() {
  if (state.transmitting || state.loopTimer) stopTransmission();
  let frame;
  try {
    frame = await prepareCurrentFrame();
  } catch (err) {
    els.txProgressLabel.textContent = err.message;
    return;
  }

  const txRate = 48000;
  const simulateDrift = els.simDrift.checked;
  const rxRate = simulateDrift ? 44100 : 48000;
  const noiseLevel = Number(els.simNoise.value) / 100;
  const echoGain = Number(els.simEcho.value) / 100;
  const burstCount = Number(els.simClaps.value);

  const mod = modulateFrame(frame.wire, state.profileId, txRate);
  const noisyPcm = simulateAcousticChannel(mod.pcm, txRate, {
    noiseLevel,
    echoDelayMs: 11,
    echoGain,
    attenuation: 0.62,
    burstCount,
    burstDurationMs: 40,
    leadJitterMs: 35,
    targetSampleRate: rxRate,
    seed: (Date.now() & 0xffff) || 1337,
  });

  try {
    const ctx = ensureAudioContext();
    const audioBuf = ctx.createBuffer(1, noisyPcm.length, rxRate);
    audioBuf.copyToChannel(noisyPcm, 0);
    const src = ctx.createBufferSource();
    src.buffer = audioBuf;
    const gain = ctx.createGain();
    gain.gain.value = 0.25;
    src.connect(state.analyser);
    src.connect(gain);
    gain.connect(ctx.destination);
    src.start();
    state.txSourceNode = src;
  } catch {}

  // Even Virtual Air Test uses the selected Auto-Band or Single-Band receiver!
  const demod = createDemodulator(rxRate);
  state.transmitting = true;
  const token = ++state.txCancelToken;

  const driftTag = simulateDrift ? '48k->44.1kHz' : '48kHz';
  els.txProgressLabel.textContent = `Virtual Air (${driftTag}, noise ${(noiseLevel * 100).toFixed(0)}%, ${burstCount} claps)...`;
  setHudState('TRANSMITTING', `VIRTUAL AIR TEST (${state.profileId})`);

  const totalLen = noisyPcm.length;
  const trail = new Float32Array(Math.round(rxRate * 0.25));
  const fullStream = new Float32Array(totalLen + trail.length);
  fullStream.set(noisyPcm, 0);

  let cursor = 0;
  const samplesPerFrame = Math.round(rxRate * 0.045);

  const pump = () => {
    if (state.txCancelToken !== token) return;
    const end = Math.min(fullStream.length, cursor + samplesPerFrame);
    const slice = fullStream.subarray(cursor, end);
    demod.pushSamples(slice);

    const copyLen = Math.min(state.liveOscBuffer.length, slice.length);
    state.liveOscBuffer.set(slice.subarray(0, copyLen));

    cursor = end;
    const frac = cursor / fullStream.length;
    els.txProgress.value = frac;
    els.txProgressPct.textContent = `${Math.round(frac * 100)}%`;

    if (cursor < fullStream.length) {
      requestAnimationFrame(pump);
    } else {
      state.transmitting = false;
      els.txProgressLabel.textContent = `Virtual Air complete (${mod.durationSec.toFixed(1)}s simulated)`;
    }
  };
  requestAnimationFrame(pump);
}

// ============================================================================
// REAL MICROPHONE RECEIVER (Raw Bypass + Auto-Band + Live Level Meter)
// ============================================================================

async function toggleMicrophone() {
  if (state.micArmed) {
    disarmMicrophone();
    return;
  }

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    els.rxProgressLabel.textContent = 'Live mic needs https:// (GitHub Pages) or http://localhost — use Virtual Air Test or Decode .WAV here!';
    return;
  }

  try {
    const ctx = ensureAudioContext();
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 1,
      },
    });

    state.micStream = stream;
    state.micSource = ctx.createMediaStreamSource(stream);
    state.demod = createDemodulator(ctx.sampleRate);
    state.micSource.connect(state.analyser);

    let attachedWorklet = false;
    if (ctx.audioWorklet && window.isSecureContext) {
      try {
        const workletCode = `
          class SonicCapture extends AudioWorkletProcessor {
            process(inputs) {
              const ch = inputs[0] && inputs[0][0];
              if (ch && ch.length) this.port.postMessage(ch);
              return true;
            }
          }
          registerProcessor('sonic-capture', SonicCapture);
        `;
        const blobUrl = URL.createObjectURL(new Blob([workletCode], { type: 'application/javascript' }));
        await ctx.audioWorklet.addModule(blobUrl);
        URL.revokeObjectURL(blobUrl);
        const node = new AudioWorkletNode(ctx, 'sonic-capture');
        node.port.onmessage = (ev) => {
          if (state.micArmed && state.demod) state.demod.pushSamples(ev.data);
        };
        const silent = ctx.createGain();
        silent.gain.value = 0;
        state.micSource.connect(node);
        node.connect(silent);
        silent.connect(ctx.destination);
        state.micProcessor = node;
        attachedWorklet = true;
      } catch {
        attachedWorklet = false;
      }
    }

    if (!attachedWorklet) {
      const proc = ctx.createScriptProcessor(2048, 1, 1);
      proc.onaudioprocess = (ev) => {
        if (!state.micArmed || !state.demod) return;
        state.demod.pushSamples(ev.inputBuffer.getChannelData(0));
      };
      const silent = ctx.createGain();
      silent.gain.value = 0;
      state.micSource.connect(proc);
      proc.connect(silent);
      silent.connect(ctx.destination);
      state.micProcessor = proc;
    }

    state.micArmed = true;
    els.micMeter.hidden = false;
    els.micBtn.setAttribute('aria-pressed', 'true');
    els.micBtn.textContent = '● LISTENING (CLICK TO DISARM)';
    els.rxProgressLabel.textContent = `Mic armed (${(ctx.sampleRate / 1000).toFixed(1)} kHz · raw bypass · ${state.autoBand ? 'Auto-Band' : state.profileId})`;
    setHudState('LISTENING', listenBannerText());
  } catch (err) {
    els.rxProgressLabel.textContent = `Mic access denied or unavailable: ${err.message}`;
  }
}

function disarmMicrophone() {
  state.micArmed = false;
  els.micMeter.hidden = true;
  if (state.micProcessor) {
    try { state.micProcessor.disconnect(); } catch {}
    state.micProcessor = null;
  }
  if (state.micSource) {
    try { state.micSource.disconnect(); } catch {}
    state.micSource = null;
  }
  if (state.micStream) {
    state.micStream.getTracks().forEach((t) => t.stop());
    state.micStream = null;
  }
  els.micBtn.setAttribute('aria-pressed', 'false');
  els.micBtn.textContent = '🎙 ARM LIVE MICROPHONE';
  els.rxProgressLabel.textContent = 'Receiver disarmed';
  setHudState('IDLE', 'IDLE · READY');
}

// ============================================================================
// WAV EXPORT & AUTO-BAND WAV DECODE
// ============================================================================

async function exportWavFile() {
  try {
    const frame = await prepareCurrentFrame();
    const sr = 48000;
    const mod = modulateFrame(frame.wire, state.profileId, sr);
    const wavBytes = encodeWav(mod.pcm, sr);
    const blob = new Blob([wavBytes], { type: 'audio/wav' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sonicdrop-${state.profileId.toLowerCase()}-${Date.now().toString(36)}.wav`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    els.txProgressLabel.textContent = `Exported ${(wavBytes.length / 1024).toFixed(1)} KB lossless WAV (${mod.durationSec.toFixed(1)}s)`;
  } catch (err) {
    els.txProgressLabel.textContent = err.message;
  }
}

async function decodeUploadedWav(file) {
  try {
    const ctx = ensureAudioContext();
    els.rxProgressLabel.textContent = `Decoding audio file "${file.name}" across all 4 bands...`;
    const arrayBuf = await file.arrayBuffer();
    const audioBuf = await ctx.decodeAudioData(arrayBuf);
    const pcm = audioBuf.getChannelData(0);

    let gotPacket = false;
    const demod = new MultiBandDemodulator(audioBuf.sampleRate, {
      getPassphrase: () => els.rxPassphrase.value,
      onPacket: (pkt) => {
        if (pkt.ok) {
          gotPacket = true;
          addDecodedCard(pkt);
          els.rxProgress.value = 1;
          els.rxProgressPct.textContent = '100%';
          els.rxProgressLabel.textContent = `Decoded "${file.name}" (${pkt.profile})!`;
        }
      },
    });

    const chunk = 2048;
    for (let i = 0; i < pcm.length; i += chunk) {
      demod.pushSamples(pcm.subarray(i, Math.min(i + chunk, pcm.length)));
    }
    demod.pushSamples(new Float32Array(Math.round(audioBuf.sampleRate * 0.25)));
    await new Promise((r) => setTimeout(r, 40));

    if (!gotPacket) {
      els.rxProgressLabel.textContent = `No valid SonicDrop signal detected in "${file.name}".`;
    }
  } catch (err) {
    els.rxProgressLabel.textContent = `Audio decode error: ${err.message}`;
  }
}

// ============================================================================
// SMART PAYLOAD PARSERS (.env, Wi-Fi QR, URLs) + AUTO-BURN MEMORY WIPE
// ============================================================================

function parseEnvPayload(text) {
  if (!text) return null;
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (lines.length === 0) return null;
  const entries = [];
  for (const line of lines) {
    const m = /^([A-Z_][A-Z0-9_]{1,60})=(.*)$/.exec(line);
    if (!m) return null;
    entries.push({ key: m[1], val: m[2] });
  }
  return entries.length > 0 ? entries : null;
}

function parseWifiPayload(text) {
  if (!text || !text.startsWith('WIFI:')) return null;
  const ssid = /S:([^;]*)/.exec(text)?.[1] || '';
  const pass = /P:([^;]*)/.exec(text)?.[1] || '';
  const auth = /T:([^;]*)/.exec(text)?.[1] || 'WPA';
  if (!ssid) return null;
  return { ssid, pass, auth, raw: text };
}

function isUrlPayload(text) {
  if (!text || text.includes('\n')) return false;
  return /^https?:\/\/[^\s]+$/i.test(text.trim());
}

function scheduleBurn(card, pkt, badgesEl) {
  if (card._burnTimer) clearInterval(card._burnTimer);
  if (!state.autoBurn || pkt.locked || !pkt.ok) return;

  let secsLeft = 30;
  const burnBadge = document.createElement('span');
  burnBadge.className = 'badge burn-badge';
  burnBadge.textContent = `🔥 BURNS IN ${secsLeft}s`;
  badgesEl.appendChild(burnBadge);

  const shred = () => {
    clearInterval(card._burnTimer);
    // Zero sensitive byte buffers in RAM before removing from DOM
    if (pkt.bytes && pkt.bytes.fill) pkt.bytes.fill(0);
    if (pkt.ciphertext && pkt.ciphertext.fill) pkt.ciphertext.fill(0);
    pkt.text = null;
    pkt.file = null;
    card.remove();
    if (!els.inboxList.querySelector('.rx-card')) {
      els.inboxEmpty.hidden = false;
    }
  };

  card._shred = shred;
  card._burnTimer = setInterval(() => {
    secsLeft--;
    if (secsLeft <= 0) {
      shred();
    } else {
      burnBadge.textContent = `🔥 BURNS IN ${secsLeft}s`;
    }
  }, 1000);
}

function renderCardContents(card, pkt) {
  if (card._burnTimer) clearInterval(card._burnTimer);
  card.innerHTML = '';
  card.className = `rx-card${pkt.ok ? '' : ' error'}`;

  const badges = document.createElement('div');
  badges.className = 'rx-card-badges';

  const statusBadge = document.createElement('span');
  statusBadge.className = `badge ${pkt.ok ? 'badge-ok' : 'badge-err'}`;
  statusBadge.textContent = pkt.ok ? '✓ CRC-16 VERIFIED' : '✕ CRC MISMATCH';
  badges.appendChild(statusBadge);

  if (pkt.encrypted) {
    const cryptoBadge = document.createElement('span');
    cryptoBadge.className = 'badge badge-crypto';
    cryptoBadge.textContent = pkt.locked ? '🔒 AES-256-GCM LOCKED' : '🔒 AES-256-GCM AUTHENTICATED';
    badges.appendChild(cryptoBadge);
  }

  if (pkt.repairedBytes > 0) {
    const rsBadge = document.createElement('span');
    rsBadge.className = 'badge badge-rs';
    rsBadge.textContent = `⚡ RS REPAIRED ${pkt.repairedBytes}B`;
    badges.appendChild(rsBadge);
  }

  const metaBadge = document.createElement('span');
  metaBadge.className = 'badge badge-meta';
  const sizeB = pkt.locked && pkt.ciphertext ? pkt.ciphertext.length : pkt.bytes.length;
  metaBadge.textContent = `${pkt.profile} · ${sizeB}B · ${pkt.avgSnrDb.toFixed(1)}dB SNR${pkt.compressed ? ' · DEFLATE' : ''}`;
  badges.appendChild(metaBadge);

  const timeBadge = document.createElement('span');
  timeBadge.className = 'badge badge-meta';
  timeBadge.textContent = pkt._timeLabel || new Date().toLocaleTimeString();
  badges.appendChild(timeBadge);

  card.appendChild(badges);

  // 1. LOCKED VAULT CARD
  if (pkt.encrypted && pkt.locked && pkt.ciphertext) {
    const vault = document.createElement('div');
    vault.className = 'vault-box';

    const hexSample = Array.from(pkt.ciphertext.slice(0, 18))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join(' ');
    const preview = document.createElement('div');
    preview.className = 'vault-cipher-preview';
    preview.textContent = `Encrypted vault (${pkt.ciphertext.length} B ciphertext + 128-bit GCM auth tag): ${hexSample}...`;
    vault.appendChild(preview);

    const row = document.createElement('div');
    row.className = 'vault-unlock-row';
    const passInput = document.createElement('input');
    passInput.type = 'password';
    passInput.autocomplete = 'new-password';
    passInput.placeholder = 'Enter passphrase to decrypt vault...';
    passInput.setAttribute('aria-label', 'Passphrase to unlock encrypted payload');

    const unlockBtn = document.createElement('button');
    unlockBtn.type = 'button';
    unlockBtn.className = 'mini-btn';
    unlockBtn.textContent = '🔓 Unlock';

    const errLine = document.createElement('div');
    errLine.className = 'vault-err';
    errLine.hidden = true;

    const tryUnlock = async () => {
      errLine.hidden = true;
      const p = passInput.value;
      if (!p) {
        errLine.textContent = 'Enter a passphrase first.';
        errLine.hidden = false;
        return;
      }
      unlockBtn.disabled = true;
      unlockBtn.textContent = 'Decrypting...';
      try {
        const unlocked = await unlockEncryptedPacket(pkt, p);
        unlocked._timeLabel = pkt._timeLabel;
        renderCardContents(card, unlocked);
      } catch {
        unlockBtn.disabled = false;
        unlockBtn.textContent = '🔓 Unlock';
        errLine.textContent = '✕ Wrong passphrase or tampered AES-GCM authentication tag.';
        errLine.hidden = false;
      }
    };

    unlockBtn.addEventListener('click', tryUnlock);
    passInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') tryUnlock();
    });

    row.appendChild(passInput);
    row.appendChild(unlockBtn);
    vault.appendChild(row);
    vault.appendChild(errLine);
    card.appendChild(vault);
    return;
  }

  // Schedule auto-burn countdown on unlocked cards when Auto-Burn is armed
  scheduleBurn(card, pkt, badges);

  // 2. FILE CARD
  if (pkt.type === PAYLOAD_TYPES.FILE && pkt.file) {
    const box = document.createElement('div');
    box.className = 'rx-file-preview';

    const left = document.createElement('div');
    left.style.display = 'flex';
    left.style.alignItems = 'center';
    left.style.gap = '10px';

    if (pkt.file.mime.startsWith('image/')) {
      const img = document.createElement('img');
      const blob = new Blob([pkt.file.data], { type: pkt.file.mime });
      img.src = URL.createObjectURL(blob);
      img.alt = pkt.file.filename;
      left.appendChild(img);
    }

    const info = document.createElement('div');
    const title = document.createElement('strong');
    title.style.fontFamily = 'var(--font-mono)';
    title.style.fontSize = '0.82rem';
    title.textContent = pkt.file.filename;
    const sub = document.createElement('div');
    sub.style.fontSize = '0.72rem';
    sub.style.color = 'var(--text-dim)';
    sub.textContent = `${pkt.file.mime} · ${pkt.file.data.length} bytes`;
    info.appendChild(title);
    info.appendChild(sub);
    left.appendChild(info);

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.className = 'mini-btn';
    dlBtn.textContent = '↓ Download';
    dlBtn.addEventListener('click', () => {
      const blob = new Blob([pkt.file.data], { type: pkt.file.mime });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = pkt.file.filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    });

    box.appendChild(left);
    box.appendChild(dlBtn);
    card.appendChild(box);
    appendBurnButton(card);
    return;
  }

  const text = pkt.text || '';

  // 3. SMART WI-FI CARD WITH SCANNABLE JOIN QR!
  const wifi = parseWifiPayload(text);
  if (wifi) {
    const wifiBox = document.createElement('div');
    wifiBox.className = 'wifi-card-body';

    const details = document.createElement('div');
    details.style.display = 'flex';
    details.style.flexDirection = 'column';
    details.style.gap = '4px';

    const heading = document.createElement('strong');
    heading.style.fontFamily = 'var(--font-mono)';
    heading.style.fontSize = '0.86rem';
    heading.textContent = `📶 Wi-Fi: ${wifi.ssid}`;

    const meta = document.createElement('div');
    meta.style.fontFamily = 'var(--font-mono)';
    meta.style.fontSize = '0.74rem';
    meta.style.color = 'var(--text-dim)';
    meta.textContent = `Security: ${wifi.auth} · Scan QR with iOS/Android to join`;

    const passLine = document.createElement('div');
    passLine.style.fontFamily = 'var(--font-mono)';
    passLine.style.fontSize = '0.76rem';
    passLine.textContent = `Password: ${'•'.repeat(Math.min(16, Math.max(6, wifi.pass.length)))}`;
    let revealed = false;

    const btnRow = document.createElement('div');
    btnRow.style.display = 'flex';
    btnRow.style.gap = '6px';
    btnRow.style.marginTop = '4px';

    const revBtn = document.createElement('button');
    revBtn.type = 'button';
    revBtn.className = 'mini-btn';
    revBtn.textContent = '👁 Reveal';
    revBtn.addEventListener('click', () => {
      revealed = !revealed;
      passLine.textContent = revealed ? `Password: ${wifi.pass}` : `Password: ${'•'.repeat(Math.min(16, Math.max(6, wifi.pass.length)))}`;
      revBtn.textContent = revealed ? 'Hide' : '👁 Reveal';
    });

    const cpBtn = document.createElement('button');
    cpBtn.type = 'button';
    cpBtn.className = 'mini-btn';
    cpBtn.textContent = 'Copy Password';
    cpBtn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(wifi.pass);
        cpBtn.textContent = 'Copied ✓';
        setTimeout(() => (cpBtn.textContent = 'Copy Password'), 1400);
      } catch {}
    });

    btnRow.appendChild(revBtn);
    btnRow.appendChild(cpBtn);
    details.appendChild(heading);
    details.appendChild(meta);
    details.appendChild(passLine);
    details.appendChild(btnRow);

    const qrWrap = document.createElement('div');
    qrWrap.className = 'wifi-qr-mini';
    qrWrap.setAttribute('aria-label', `Wi-Fi Join QR code for ${wifi.ssid}`);
    try {
      qrWrap.innerHTML = renderQrSvg(wifi.raw, { fg: '#07090d', bg: '#ffffff', quietZone: 2 });
    } catch {}

    wifiBox.appendChild(details);
    wifiBox.appendChild(qrWrap);
    card.appendChild(wifiBox);
    appendBurnButton(card);
    return;
  }

  // 4. SMART .env MASKED SECRETS CARD!
  const envEntries = parseEnvPayload(text);
  if (envEntries) {
    const rowsWrap = document.createElement('div');
    rowsWrap.className = 'env-rows';

    for (const item of envEntries) {
      const row = document.createElement('div');
      row.className = 'env-row';

      const kEl = document.createElement('span');
      kEl.className = 'env-key';
      kEl.textContent = `${item.key}=`;

      const vEl = document.createElement('span');
      vEl.className = 'env-val';
      const masked = '•'.repeat(Math.min(18, Math.max(6, item.val.length)));
      vEl.textContent = masked;
      let shown = false;

      const revBtn = document.createElement('button');
      revBtn.type = 'button';
      revBtn.className = 'mini-btn';
      revBtn.textContent = '👁';
      revBtn.title = 'Reveal value';
      revBtn.addEventListener('click', () => {
        shown = !shown;
        vEl.textContent = shown ? item.val : masked;
      });

      const cpBtn = document.createElement('button');
      cpBtn.type = 'button';
      cpBtn.className = 'mini-btn';
      cpBtn.textContent = 'Copy';
      cpBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(item.val);
          cpBtn.textContent = '✓';
          setTimeout(() => (cpBtn.textContent = 'Copy'), 1200);
        } catch {}
      });

      row.appendChild(kEl);
      row.appendChild(vEl);
      row.appendChild(revBtn);
      row.appendChild(cpBtn);
      rowsWrap.appendChild(row);
    }

    card.appendChild(rowsWrap);

    const actions = document.createElement('div');
    actions.className = 'rx-card-actions';

    const dlEnv = document.createElement('button');
    dlEnv.type = 'button';
    dlEnv.className = 'mini-btn';
    dlEnv.textContent = '↓ Download .env';
    dlEnv.addEventListener('click', () => {
      const blob = new Blob([text + '\n'], { type: 'text/plain' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = '.env';
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    });

    const cpAll = document.createElement('button');
    cpAll.type = 'button';
    cpAll.className = 'mini-btn';
    cpAll.textContent = 'Copy All';
    cpAll.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(text);
        cpAll.textContent = 'Copied ✓';
        setTimeout(() => (cpAll.textContent = 'Copy All'), 1400);
      } catch {}
    });

    actions.appendChild(dlEnv);
    actions.appendChild(cpAll);
    if (card._shred) actions.appendChild(makeBurnNowBtn(card));
    card.appendChild(actions);
    return;
  }

  // 5. STANDARD TEXT / URL CARD
  const pre = document.createElement('pre');
  pre.className = 'rx-payload';
  pre.textContent = text;
  card.appendChild(pre);

  const actions = document.createElement('div');
  actions.className = 'rx-card-actions';

  if (isUrlPayload(text)) {
    const openLink = document.createElement('a');
    openLink.href = text.trim();
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.className = 'mini-btn';
    openLink.style.textDecoration = 'none';
    openLink.textContent = 'Open Link ↗';
    actions.appendChild(openLink);
  }

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'mini-btn';
  copyBtn.textContent = 'Copy';
  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = 'Copied ✓';
      setTimeout(() => (copyBtn.textContent = 'Copy'), 1400);
    } catch {}
  });
  actions.appendChild(copyBtn);
  if (card._shred) actions.appendChild(makeBurnNowBtn(card));
  card.appendChild(actions);
}

function makeBurnNowBtn(card) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'mini-btn';
  b.textContent = '🔥 Burn Now';
  b.addEventListener('click', () => card._shred && card._shred());
  return b;
}

function appendBurnButton(card) {
  if (!card._shred) return;
  const actions = document.createElement('div');
  actions.className = 'rx-card-actions';
  actions.appendChild(makeBurnNowBtn(card));
  card.appendChild(actions);
}

function addDecodedCard(pkt) {
  state.decodedCount++;
  els.inboxEmpty.hidden = true;
  pkt._timeLabel = new Date().toLocaleTimeString();

  const card = document.createElement('article');
  renderCardContents(card, pkt);
  els.inboxList.prepend(card);
}

// ============================================================================
// 60 FPS WATERFALL SPECTROGRAM + TONE-LOCK MATRIX VISUALIZER
// ============================================================================

const wfCanvas = els.waterfallCanvas;
const wfCtx = wfCanvas.getContext('2d', { alpha: false });
const mxCanvas = els.matrixCanvas;
const mxCtx = mxCanvas.getContext('2d', { alpha: false });

const wfOff = document.createElement('canvas');
const wfOffCtx = wfOff.getContext('2d', { alpha: false });
const wfScratch = document.createElement('canvas');
const wfScratchCtx = wfScratch.getContext('2d', { alpha: false });
let fftBins = null;
let timeDomain = null;

function resizeCanvases() {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const wfRect = wfCanvas.getBoundingClientRect();
  const newW = Math.max(320, Math.floor(wfRect.width * dpr));
  const newH = Math.max(120, Math.floor(wfRect.height * dpr));

  if (wfCanvas.width !== newW || wfCanvas.height !== newH) {
    if (wfOff.width > 0 && wfOff.height > 0) {
      wfScratch.width = wfOff.width;
      wfScratch.height = wfOff.height;
      wfScratchCtx.drawImage(wfOff, 0, 0);
    }
    wfCanvas.width = newW;
    wfCanvas.height = newH;
    wfOff.width = newW;
    wfOff.height = newH;
    wfOffCtx.fillStyle = '#040609';
    wfOffCtx.fillRect(0, 0, newW, newH);
    if (wfScratch.width > 0 && wfScratch.height > 0) {
      wfOffCtx.drawImage(wfScratch, 0, 0, newW, newH);
    }
    wfScratch.width = newW;
    wfScratch.height = newH;
  }

  const mxRect = mxCanvas.getBoundingClientRect();
  const newMW = Math.max(320, Math.floor(mxRect.width * dpr));
  const newMH = Math.max(48, Math.floor(mxRect.height * dpr));
  if (mxCanvas.width !== newMW || mxCanvas.height !== newMH) {
    mxCanvas.width = newMW;
    mxCanvas.height = newMH;
  }
}

function heatColor(v, profileId) {
  const x = Math.max(0, Math.min(1, v));
  if (x < 0.08) return [4, 7, 12];
  if (profileId === 'STEALTH') {
    if (x < 0.5) {
      const t = (x - 0.08) / 0.42;
      return [Math.round(35 + t * 120), Math.round(14 + t * 45), Math.round(70 + t * 170)];
    }
    const t = (x - 0.5) / 0.5;
    return [Math.round(155 + t * 100), Math.round(59 + t * 185), Math.round(240 + t * 15)];
  }
  if (profileId === 'HARMONY') {
    if (x < 0.5) {
      const t = (x - 0.08) / 0.42;
      return [Math.round(28 + t * 185), Math.round(20 + t * 110), Math.round(8 + t * 12)];
    }
    const t = (x - 0.5) / 0.5;
    return [Math.round(213 + t * 42), Math.round(130 + t * 115), Math.round(20 + t * 190)];
  }
  if (x < 0.45) {
    const t = (x - 0.08) / 0.37;
    return [Math.round(5 + t * 8), Math.round(25 + t * 140), Math.round(45 + t * 145)];
  }
  if (x < 0.78) {
    const t = (x - 0.45) / 0.33;
    return [Math.round(13 + t * 235), Math.round(165 + t * 70), Math.round(190 - t * 120)];
  }
  const t = (x - 0.78) / 0.22;
  return [255, Math.round(235 + t * 20), Math.round(70 + t * 180)];
}

function renderVisualizers() {
  const w = wfCanvas.width;
  const h = wfCanvas.height;
  const p = PROFILES[state.profileId];
  const shouldScrollWaterfall = state.micArmed || state.transmitting;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const step = Math.max(2, Math.round(3 * dpr));
  const minF = Math.max(200, p.sync0 - p.df * 3);
  const maxF = p.sync1 + p.df * 3;
  const sr = state.audioCtx ? state.audioCtx.sampleRate : 48000;

  let hasLiveAudio = false;
  let fftPeak = 0;
  if (state.analyser) {
    if (!fftBins || fftBins.length !== state.analyser.frequencyBinCount) {
      fftBins = new Uint8Array(state.analyser.frequencyBinCount);
      timeDomain = new Float32Array(state.analyser.fftSize);
    }
    state.analyser.getByteFrequencyData(fftBins);
    state.analyser.getFloatTimeDomainData(timeDomain);
    for (let i = 0; i < fftBins.length; i++) {
      if (fftBins[i] > fftPeak) fftPeak = fftBins[i];
    }
    hasLiveAudio = shouldScrollWaterfall && fftPeak > 30;
  }

  if (shouldScrollWaterfall) {
    wfScratchCtx.drawImage(wfOff, 0, 0);
    wfOffCtx.drawImage(wfScratch, step, 0, w - step, h, 0, 0, w - step, h);

    let oscRms = 0;
    if (!hasLiveAudio && state.transmitting) {
      let sumSq = 0;
      for (let i = 0; i < state.liveOscBuffer.length; i++) {
        const v = state.liveOscBuffer[i];
        sumSq += v * v;
      }
      oscRms = Math.sqrt(sumSq / state.liveOscBuffer.length);
    }

    const colImg = wfOffCtx.createImageData(step, h);
    const data = colImg.data;
    const binHz = sr / (state.analyser ? state.analyser.fftSize : 2048);

    for (let y = 0; y < h; y++) {
      const frac = 1 - y / h;
      const freq = minF + frac * (maxF - minF);
      let amp = 0;

      if (hasLiveAudio && fftBins) {
        const bin = Math.round(freq / binHz);
        if (bin >= 0 && bin < fftBins.length) {
          amp = Math.pow(fftBins[bin] / 255, 1.35);
        }
      } else {
        const bw = p.df * 0.85;
        const dS0 = Math.abs(freq - p.sync0);
        if (dS0 < bw) amp = Math.max(amp, state.syncEnergy[0] * (1 - dS0 / bw));
        const dS1 = Math.abs(freq - p.sync1);
        if (dS1 < bw) amp = Math.max(amp, state.syncEnergy[1] * (1 - dS1 / bw));

        for (let i = 0; i < 16; i++) {
          const lf = p.customLowFreqs ? p.customLowFreqs[i] : p.lowBase + i * p.df;
          const d = Math.abs(freq - lf);
          if (d < bw) amp = Math.max(amp, state.toneEnergyLow[i] * (1 - d / bw));
        }
        if (p.dualTone) {
          const hiIdx = Math.round((freq - p.highBase) / p.df);
          if (hiIdx >= 0 && hiIdx < 16) {
            const d = Math.abs(freq - (p.highBase + hiIdx * p.df));
            if (d < bw) amp = Math.max(amp, state.toneEnergyHigh[hiIdx] * (1 - d / bw));
          }
        }
        if (oscRms > 0.42) {
          amp = Math.max(amp, Math.min(0.95, (oscRms - 0.32) * 1.15 * (0.6 + 0.4 * Math.sin(y * 0.7))));
        } else if (oscRms > 0.02) {
          amp = Math.max(amp, Math.min(0.16, oscRms * 0.35));
        }
      }

      const nearSync = Math.abs(freq - p.sync0) < p.df * 0.2 || Math.abs(freq - p.sync1) < p.df * 0.2;
      const [r, g, b] = heatColor(amp, state.profileId);
      for (let sx = 0; sx < step; sx++) {
        const idx = (y * step + sx) * 4;
        data[idx] = nearSync ? Math.max(r, 22) : r;
        data[idx + 1] = nearSync ? Math.max(g, 42) : g;
        data[idx + 2] = nearSync ? Math.max(b, 55) : b;
        data[idx + 3] = 255;
      }
    }
    wfOffCtx.putImageData(colImg, w - step, 0);
  }
  wfCtx.drawImage(wfOff, 0, 0);

  wfCtx.save();
  wfCtx.fillStyle = 'rgba(138, 153, 179, 0.72)';
  wfCtx.font = `${Math.max(10, Math.round(h * 0.075))}px ui-monospace, monospace`;
  wfCtx.fillText(`${(maxF / 1000).toFixed(2)} kHz`, 10, 18);
  wfCtx.fillText(`${(((minF + maxF) / 2) / 1000).toFixed(2)} kHz`, 10, h / 2 + 4);
  wfCtx.fillText(`${(minF / 1000).toFixed(2)} kHz`, 10, h - 8);

  const waveSrc = hasLiveAudio && timeDomain ? timeDomain : state.liveOscBuffer;
  wfCtx.beginPath();
  wfCtx.strokeStyle = state.profileId === 'STEALTH'
    ? 'rgba(176, 116, 255, 0.55)'
    : state.profileId === 'HARMONY'
      ? 'rgba(245, 158, 11, 0.58)'
      : 'rgba(0, 245, 196, 0.52)';
  wfCtx.lineWidth = 1.4;
  const oscMid = h * 0.78;
  const oscAmp = h * 0.16;
  const stride = Math.max(1, Math.floor(waveSrc.length / 240));
  for (let i = 0, x = 0; i < waveSrc.length; i += stride, x++) {
    const px = (x / (waveSrc.length / stride)) * w;
    const py = oscMid + waveSrc[i] * oscAmp;
    if (x === 0) wfCtx.moveTo(px, py);
    else wfCtx.lineTo(px, py);
  }
  wfCtx.stroke();
  wfCtx.restore();

  const mw = mxCanvas.width;
  const mh = mxCanvas.height;
  mxCtx.fillStyle = '#06090e';
  mxCtx.fillRect(0, 0, mw, mh);

  const channels = p.dualTone ? 34 : 18;
  const padX = 12;
  const gap = 3;
  const barW = (mw - padX * 2 - gap * (channels - 1)) / channels;

  for (let c = 0; c < channels; c++) {
    let level = 0;
    let isActive = false;
    let isSync = false;

    if (c === 0) {
      level = state.syncEnergy[0];
      isSync = true;
    } else if (c === channels - 1) {
      level = state.syncEnergy[1];
      isSync = true;
    } else if (c <= 16) {
      const idx = c - 1;
      level = state.toneEnergyLow[idx];
      isActive = idx === state.activeLowBin;
    } else {
      const idx = c - 17;
      level = state.toneEnergyHigh[idx];
      isActive = idx === state.activeHighBin;
    }

    const x = padX + c * (barW + gap);
    const maxBarH = mh - 18;
    const bh = Math.max(3, Math.round(level * maxBarH));
    const y = mh - 12 - bh;

    mxCtx.fillStyle = '#0e1420';
    mxCtx.fillRect(x, 6, barW, maxBarH);

    if (isSync) {
      mxCtx.fillStyle = level > 0.2 ? '#ffb020' : '#3a2e14';
    } else if (isActive) {
      mxCtx.fillStyle = state.profileId === 'STEALTH' ? '#d5a8ff' : state.profileId === 'HARMONY' ? '#fbbf24' : '#00f5c4';
    } else {
      mxCtx.fillStyle = state.profileId === 'STEALTH'
        ? 'rgba(176, 116, 255, 0.35)'
        : state.profileId === 'HARMONY'
          ? 'rgba(245, 158, 11, 0.35)'
          : 'rgba(0, 245, 196, 0.32)';
    }
    mxCtx.fillRect(x, y, barW, bh);

    if (c === 0 || c === channels - 1 || c === 1 || (p.dualTone && c === 17)) {
      mxCtx.fillStyle = isSync ? '#ffb020' : '#58667d';
      mxCtx.font = `${Math.max(8, Math.round(mh * 0.14))}px ui-monospace, monospace`;
      const lbl = c === 0 ? 'S0' : c === channels - 1 ? 'S1' : c === 1 ? 'LO' : 'HI';
      mxCtx.fillText(lbl, x, mh - 2);
    }
  }

  for (let i = 0; i < 16; i++) {
    state.toneEnergyLow[i] *= 0.9;
    state.toneEnergyHigh[i] *= 0.9;
  }
  state.syncEnergy[0] *= 0.88;
  state.syncEnergy[1] *= 0.88;

  requestAnimationFrame(renderVisualizers);
}

// ============================================================================
// EVENT WIRING & OFFLINE PWA SERVICE WORKER
// ============================================================================

function selectProfile(id, { keepDemod = false } = {}) {
  if (!PROFILES[id]) return;
  state.profileId = id;
  document.body.dataset.profile = id;
  els.bandReadout.textContent = PROFILES[id].freqRangeLabel;
  for (const btn of els.profileBtns) {
    btn.setAttribute('aria-pressed', String(btn.dataset.profile === id));
  }
  if (!keepDemod && state.demod && !state.autoBand && typeof state.demod.setProfile === 'function') {
    state.demod.setProfile(id);
  }
  if (state.micArmed && !keepDemod) {
    setHudState('LISTENING', listenBannerText());
  }
  updatePacketStats();
}

function attachFile(filename, mime, data) {
  if (data.length > 8192) {
    els.packetStats.textContent = `File too large (${data.length} B). Keep acoustic payloads <= 8 KB.`;
    return;
  }
  state.attachedFile = { filename, mime: mime || 'application/octet-stream', data };
  els.attachedFileName.textContent = `${filename} (${data.length} B)`;
  els.attachedFilePill.hidden = false;
  els.payloadInput.value = '';
  els.payloadInput.placeholder = `Attached file ready: ${filename}`;
  updatePacketStats();
}

function clearAttachedFile() {
  state.attachedFile = null;
  els.attachedFilePill.hidden = true;
  els.payloadInput.placeholder = 'Paste .env secrets, Wi-Fi credentials, SSH keys, URLs, or drop a file (<= 8 KB)...';
  updatePacketStats();
}

function syncCryptoBarUi() {
  const txHas = els.txPassphrase.value.length > 0;
  els.txCryptoBar.classList.toggle('armed', txHas);
  els.txCryptoPill.textContent = txHas ? '🔒 AES-256-GCM' : '🔓 PLAINTEXT';
  const rxHas = els.rxPassphrase.value.length > 0;
  els.rxCryptoBar.classList.toggle('armed', rxHas);
  els.rxCryptoPill.textContent = rxHas ? '🔑 KEY ARMED' : '🔑 AUTO-DECRYPT';
}

els.profileBtns.forEach((btn) => {
  btn.addEventListener('click', () => selectProfile(btn.dataset.profile));
});

els.presetBtns.forEach((btn) => {
  btn.addEventListener('click', () => {
    const p = DEMO_PRESETS[btn.dataset.preset];
    if (!p) return;
    if (p.type === 'file') {
      attachFile(p.filename, p.mime, p.data);
    } else {
      clearAttachedFile();
      els.payloadInput.value = p.value;
      updatePacketStats();
    }
  });
});

els.payloadInput.addEventListener('input', () => {
  if (state.attachedFile && els.payloadInput.value.trim()) clearAttachedFile();
  schedulePacketStatsUpdate();
});

els.txPassphrase.addEventListener('input', () => {
  syncCryptoBarUi();
  schedulePacketStatsUpdate();
});
els.rxPassphrase.addEventListener('input', syncCryptoBarUi);

els.genRoomCodeBtn.addEventListener('click', () => {
  const code = generateRoomCode();
  els.txPassphrase.value = code;
  els.txPassphrase.type = 'text';
  els.toggleTxPassBtn.textContent = 'Hide';
  syncCryptoBarUi();
  schedulePacketStatsUpdate();
});

els.toggleTxPassBtn.addEventListener('click', () => {
  const showing = els.txPassphrase.type === 'text';
  els.txPassphrase.type = showing ? 'password' : 'text';
  els.toggleTxPassBtn.textContent = showing ? 'Show' : 'Hide';
});

els.pairPhoneBtn.addEventListener('click', () => {
  const targetUrl = location.protocol.startsWith('http')
    ? location.href
    : 'https://michaelversluis.github.io/sonicdrop/';
  els.pairQrWrap.innerHTML = renderQrSvg(targetUrl, { fg: '#07090d', bg: '#ffffff', quietZone: 2 });
  els.pairUrlNote.textContent = targetUrl;
  els.pairDialog.showModal();
});

els.autoBandBtn.addEventListener('click', () => {
  state.autoBand = !state.autoBand;
  els.autoBandBtn.setAttribute('aria-pressed', String(state.autoBand));
  if (state.micArmed && state.audioCtx) {
    state.demod = createDemodulator(state.audioCtx.sampleRate);
    setHudState('LISTENING', listenBannerText());
  }
});

els.autoBurnBtn.addEventListener('click', () => {
  state.autoBurn = !state.autoBurn;
  els.autoBurnBtn.setAttribute('aria-pressed', String(state.autoBurn));
});

els.loopToggleBtn.addEventListener('click', () => {
  state.loopMode = !state.loopMode;
  els.loopToggleBtn.setAttribute('aria-pressed', String(state.loopMode));
  if (!state.loopMode && state.loopTimer) stopTransmission();
});

els.attachFileBtn.addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', async () => {
  const f = els.fileInput.files && els.fileInput.files[0];
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  attachFile(f.name, f.type, bytes);
  els.fileInput.value = '';
});
els.clearFileBtn.addEventListener('click', clearAttachedFile);

els.dropzone.addEventListener('dragover', (e) => {
  e.preventDefault();
  els.dropzone.classList.add('drag-over');
});
els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('drag-over'));
els.dropzone.addEventListener('drop', async (e) => {
  e.preventDefault();
  els.dropzone.classList.remove('drag-over');
  const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
  if (!f) return;
  const bytes = new Uint8Array(await f.arrayBuffer());
  attachFile(f.name, f.type, bytes);
});

els.txBtn.addEventListener('click', transmitOverSpeaker);
els.virtualAirBtn.addEventListener('click', runVirtualAirTest);
els.pingBtn.addEventListener('click', sendRangePing);
els.exportWavBtn.addEventListener('click', exportWavFile);
els.micBtn.addEventListener('click', toggleMicrophone);
els.decodeWavBtn.addEventListener('click', () => els.wavFileInput.click());
els.wavFileInput.addEventListener('change', () => {
  const f = els.wavFileInput.files && els.wavFileInput.files[0];
  if (f) decodeUploadedWav(f);
  els.wavFileInput.value = '';
});

els.simNoise.addEventListener('input', () => (els.simNoiseVal.textContent = `${els.simNoise.value}%`));
els.simEcho.addEventListener('input', () => (els.simEchoVal.textContent = `${els.simEcho.value}%`));
els.simClaps.addEventListener('input', () => (els.simClapsVal.textContent = `${els.simClaps.value}`));
els.simDrift.addEventListener('change', () => (els.simDriftVal.textContent = els.simDrift.checked ? '48k -> 44.1k' : 'Locked 48k'));

// Register Offline PWA Service Worker cleanly (only on https:// or localhost)
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}

window.addEventListener('resize', resizeCanvases);
resizeCanvases();
els.payloadInput.value = DEMO_PRESETS.env.value;
selectProfile('SONIC');
requestAnimationFrame(renderVisualizers);
