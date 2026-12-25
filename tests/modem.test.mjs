import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PROFILES,
  PAYLOAD_TYPES,
  rsEncode,
  rsDecode,
  crc8,
  crc16,
  packFilePayload,
  unpackFilePayload,
  buildFrame,
  unlockEncryptedPacket,
  modulateFrame,
  SonicDemodulator,
  MultiBandDemodulator,
  encodeWav,
  simulateAcousticChannel,
  generateRoomCode,
} from '../src/modem.js';
import { generateQrMatrix, renderQrSvg } from '../src/qr.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));

const te = new TextEncoder();

async function runModemRoundtrip({ label, text, file, profileId, txRate = 48000, rxRate = 48000, channelOpts = null }) {
  const payloadBytes = file
    ? packFilePayload(file.filename, file.mime, file.data)
    : te.encode(text);

  const frame = await buildFrame({
    type: file ? PAYLOAD_TYPES.FILE : PAYLOAD_TYPES.TEXT,
    payloadBytes,
    compress: true,
  });

  const mod = modulateFrame(frame.wire, profileId, txRate);
  let rxPcm = mod.pcm;
  if (channelOpts) {
    rxPcm = simulateAcousticChannel(mod.pcm, txRate, { ...channelOpts, targetSampleRate: rxRate });
  }

  let received = null;
  let lockCount = 0;
  let abortReason = null;

  const demod = new SonicDemodulator(profileId, rxRate, {
    onLock: () => lockCount++,
    onAbort: (r) => { abortReason = r; },
    onPacket: (pkt) => { received = pkt; },
  });

  // Stream in realistic WebAudio 1024-sample chunks + trailing silence flush
  const chunkSize = 1024;
  for (let i = 0; i < rxPcm.length; i += chunkSize) {
    demod.pushSamples(rxPcm.subarray(i, Math.min(i + chunkSize, rxPcm.length)));
  }
  demod.pushSamples(new Float32Array(rxRate * 0.2));

  // Wait a microtask for async decompression if compressed
  await new Promise((r) => setTimeout(r, 25));

  assert.ok(lockCount >= 1, `[${label}] Failed to lock onto preamble (abort=${abortReason})`);
  assert.ok(received, `[${label}] Did not emit decoded packet (state=${demod.state}, abort=${abortReason})`);
  assert.equal(received.ok, true, `[${label}] Packet CRC/ECC failed (crcOk=${received.crcOk}, repaired=${received.repairedBytes})`);

  if (file) {
    assert.equal(received.file.filename, file.filename);
    assert.equal(received.file.mime, file.mime);
    assert.deepEqual(Array.from(received.file.data), Array.from(file.data));
  } else {
    assert.equal(received.text, text, `[${label}] Text mismatch!`);
  }

  console.log(
    `PASS  ${label.padEnd(48)} | ${profileId.padEnd(7)} | ${mod.durationSec.toFixed(2)}s | ` +
    `SNR ${received.avgSnrDb.toFixed(1)}dB | RS repaired: ${received.repairedBytes}B` +
    (frame.compressed ? ' | DEFLATE' : '')
  );
  return received;
}

async function main() {
  console.log('=== SONICDROP DSP VERIFICATION SUITE ===\n');

  // 1. Fuzz-test Reed-Solomon GF(256) with 500 random multi-byte corruptions (1..4 byte errors)
  let seed = 42;
  const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  for (let trial = 0; trial < 500; trial++) {
    const len = 4 + (trial % 21);
    const data = new Uint8Array(len);
    for (let i = 0; i < len; i++) data[i] = Math.floor(rand() * 256);
    const encoded = rsEncode(data, 8);
    const corrupted = new Uint8Array(encoded);
    const numErrors = 1 + (trial % 4); // up to 4 errors (max for 8 parity bytes)
    const used = new Set();
    while (used.size < numErrors) {
      const pos = Math.floor(rand() * corrupted.length);
      if (used.has(pos)) continue;
      used.add(pos);
      corrupted[pos] ^= (1 + Math.floor(rand() * 255));
    }
    const decoded = rsDecode(corrupted, 8);
    assert.equal(decoded.ok, true, `RS trial ${trial} failed for ${numErrors} errors`);
    assert.equal(decoded.repaired, numErrors);
    assert.deepEqual(Array.from(decoded.data), Array.from(data));
  }
  console.log('PASS  Reed-Solomon GF(256) 500x fuzz (1-4 byte errors)   | 100% bit-exact recovery');

  // 2. Clean loopback across ALL 3 profiles
  await runModemRoundtrip({
    label: 'Clean loopback (UTF-8 + Emoji)',
    text: 'AirDrop over sound waves — zero Wi-Fi, zero Bluetooth! 🔊⚡',
    profileId: 'SONIC',
  });
  await runModemRoundtrip({
    label: 'Stealth ultrasonic loopback (16-18.5 kHz)',
    text: 'SONICDROP_STEALTH_TEST_PAYLOAD_16KHZ_OK',
    profileId: 'STEALTH',
  });
  await runModemRoundtrip({
    label: 'Long-range single-tone CHORD loopback',
    text: 'Emergency offline mesh beacon: 52.3676 N, 4.9041 E',
    profileId: 'CHORD',
  });
  await runModemRoundtrip({
    label: 'Musical Pentatonic HARMONY + Room Echo/Noise',
    text: 'Harmony chime test — pleasant pentatonic acoustic transfer!',
    profileId: 'HARMONY',
    txRate: 48000,
    rxRate: 44100,
    channelOpts: { noiseLevel: 0.04, echoDelayMs: 11, echoGain: 0.18, leadJitterMs: 44 },
  });

  // 3. Cross-sample-rate transfer: 48 kHz MacBook -> 44.1 kHz iPhone + room reverb + noise
  await runModemRoundtrip({
    label: '48kHz MacBook -> 44.1kHz iPhone + Room Noise/Echo',
    text: 'Transmitted from 48kHz speaker to 44.1kHz mic with room echo and background noise!',
    profileId: 'SONIC',
    txRate: 48000,
    rxRate: 44100,
    channelOpts: { noiseLevel: 0.05, echoDelayMs: 12, echoGain: 0.22, attenuation: 0.55, leadJitterMs: 67 },
  });

  // 4. Harsh impulse corruption (claps/coughs wiping out symbols!) — prove RS repairs mid-air!
  const harshRes = await runModemRoundtrip({
    label: 'Harsh room + 2 loud claps (RS mid-air repair!)',
    text: 'Even if someone claps right over this audio burst, Reed-Solomon reconstructs every bit.',
    profileId: 'SONIC',
    txRate: 48000,
    rxRate: 48000,
    channelOpts: { noiseLevel: 0.05, echoDelayMs: 10, echoGain: 0.2, burstCount: 2, burstDurationMs: 42, leadJitterMs: 39, seed: 99 },
  });
  assert.ok(harshRes.repairedBytes > 0, 'Expected claps to cause errors that RS actively repaired');

  // 5. Binary file transfer + Deflate compression
  const svgSnippet = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="28" fill="#00f0b5"/><path d="M22 32h20M32 22v20" stroke="#080b10" stroke-width="5"/></svg>`;
  await runModemRoundtrip({
    label: 'Binary file transfer (SVG + Deflate + Room)',
    file: { filename: 'badge.svg', mime: 'image/svg+xml', data: te.encode(svgSnippet) },
    profileId: 'SONIC',
    txRate: 48000,
    rxRate: 44100,
    channelOpts: { noiseLevel: 0.04, echoDelayMs: 9, echoGain: 0.16, leadJitterMs: 111 },
  });

  // 6. False-positive rejection test: pure white/pink noise + speech-like sweeps should NOT trigger
  let falseLocks = 0;
  const noiseDemod = new SonicDemodulator('SONIC', 48000, {
    onHeader: () => falseLocks++,
  });
  const noiseBuf = simulateAcousticChannel(new Float32Array(48000 * 3), 48000, { noiseLevel: 0.35, seed: 777 });
  noiseDemod.pushSamples(noiseBuf);
  assert.equal(falseLocks, 0, 'False header lock on pure noise!');
  console.log('PASS  3.0s broadband room noise rejection                | 0 false triggers');

  // 7. AES-256-GCM encrypted transfer over noisy room + 2 claps + wrong-passphrase rejection + live vault unlock!
  const secretMsg = 'TOP_SECRET_WALLET_RECOVERY: alpha bravo charlie delta echo foxtrot 2026';
  const encFrame = await buildFrame({
    type: PAYLOAD_TYPES.TEXT,
    payloadBytes: te.encode(secretMsg),
    compress: true,
    passphrase: 'airgap-vault-password',
  });
  assert.equal(encFrame.encrypted, true);
  // Prove plaintext does NOT appear anywhere in the wire bytes
  const wireStr = Buffer.from(encFrame.wire).toString('latin1');
  assert.equal(wireStr.includes('TOP_SECRET'), false, 'Plaintext leaked into wire bytes!');

  const encMod = modulateFrame(encFrame.wire, 'SONIC', 48000);
  const encNoisy = simulateAcousticChannel(encMod.pcm, 48000, {
    noiseLevel: 0.045,
    echoDelayMs: 11,
    echoGain: 0.18,
    burstCount: 2,
    burstDurationMs: 40,
    leadJitterMs: 51,
    targetSampleRate: 44100,
    seed: 2026,
  });

  // First receive WITHOUT passphrase -> must arrive as locked encrypted vault
  let lockedPkt = null;
  const encDemod = new SonicDemodulator('SONIC', 44100, {
    onPacket: (p) => { lockedPkt = p; },
  });
  for (let i = 0; i < encNoisy.length; i += 1024) {
    encDemod.pushSamples(encNoisy.subarray(i, Math.min(i + 1024, encNoisy.length)));
  }
  encDemod.pushSamples(new Float32Array(44100 * 0.25));
  await new Promise((r) => setTimeout(r, 80));

  assert.ok(lockedPkt && lockedPkt.ok && lockedPkt.encrypted && lockedPkt.locked, 'Encrypted packet did not arrive as locked vault');
  assert.equal(lockedPkt.text, null, 'Locked vault should never expose plaintext');

  // Wrong passphrase MUST fail GCM auth tag
  let wrongFailed = false;
  try {
    await unlockEncryptedPacket(lockedPkt, 'wrong-password');
  } catch {
    wrongFailed = true;
  }
  assert.equal(wrongFailed, true, 'Wrong passphrase was not rejected by AES-256-GCM!');

  // Correct passphrase MUST unlock bit-exact plaintext
  const unlockedPkt = await unlockEncryptedPacket(lockedPkt, 'airgap-vault-password');
  assert.equal(unlockedPkt.decrypted, true);
  assert.equal(unlockedPkt.text, secretMsg);
  console.log(
    `PASS  AES-256-GCM + 48k->44.1k + 2 claps + Vault Unlock  | SONIC   | ${encMod.durationSec.toFixed(2)}s | ` +
    `SNR ${lockedPkt.avgSnrDb.toFixed(1)}dB | RS repaired: ${lockedPkt.repairedBytes}B | GCM AUTH OK`
  );

  // 8. Auto-Band MultiBandDemodulator (switches seamlessly between HARMONY -> STEALTH -> SONIC!)
  const autoDetected = [];
  const autoReceived = [];
  const multiDemod = new MultiBandDemodulator(48000, {
    onAutoProfile: (id) => autoDetected.push(id),
    onPacket: (p) => autoReceived.push(p),
  });
  for (const [prof, msg] of [
    ['HARMONY', 'AUTO_BAND_HARMONY_OK'],
    ['STEALTH', 'AUTO_BAND_STEALTH_OK'],
    ['SONIC', 'AUTO_BAND_SONIC_OK'],
  ]) {
    const fr = await buildFrame({ payloadBytes: te.encode(msg), compress: false });
    const m = modulateFrame(fr.wire, prof, 48000, 0.05, 0.12);
    for (let i = 0; i < m.pcm.length; i += 1024) {
      multiDemod.pushSamples(m.pcm.subarray(i, Math.min(i + 1024, m.pcm.length)));
    }
    multiDemod.pushSamples(new Float32Array(48000 * 0.2));
  }
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(autoDetected, ['HARMONY', 'STEALTH', 'SONIC']);
  assert.deepEqual(autoReceived.map((p) => p.text), ['AUTO_BAND_HARMONY_OK', 'AUTO_BAND_STEALTH_OK', 'AUTO_BAND_SONIC_OK']);
  console.log('PASS  Auto-Band Multi-Profile (HARMONY->STEALTH->SONIC)  | 3/3 auto-locked seamlessly');

  // 9. Range Ping frame check
  let pingRx = null;
  const pingDemod = new MultiBandDemodulator(48000, { onPacket: (p) => { pingRx = p; } });
  const pingFrame = await buildFrame({ type: PAYLOAD_TYPES.PING, payloadBytes: te.encode('PING'), compress: false });
  const pingMod = modulateFrame(pingFrame.wire, 'SONIC', 48000);
  pingDemod.pushSamples(pingMod.pcm);
  pingDemod.pushSamples(new Float32Array(48000 * 0.2));
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(pingRx && pingRx.ok && pingRx.type === PAYLOAD_TYPES.PING);
  console.log(`PASS  Acoustic Range Ping (${pingMod.durationSec.toFixed(2)}s)                        | SNR ${pingRx.avgSnrDb.toFixed(1)} dB`);

  // 10. Zero-dep ISO/IEC 18004 QR generator + Diceware room code check
  const qrUrl = generateQrMatrix('https://michaelversluis.github.io/sonicdrop/');
  const qrWifi = renderQrSvg('WIFI:T:WPA;S:StudioAirGap;P:demo-pass;;');
  assert.ok(qrUrl.size >= 25 && qrUrl.modules[0][0] === 1 && qrUrl.modules[qrUrl.size - 8][8] === 1);
  assert.ok(qrWifi.startsWith('<svg') && qrWifi.includes('<path d="M'));
  const roomCode = generateRoomCode();
  assert.match(roomCode, /^[a-z]+-[a-z]+-\d{2}-[a-z]+$/);
  console.log(`PASS  Zero-dep QR Matrix (v${qrUrl.version}, ${qrUrl.size}x${qrUrl.size}) & Room Code        | "${roomCode}"`);

  // 11. Terminal CLI end-to-end encrypted send -> decode check
  const tmpWav = path.join(os.tmpdir(), `sonicdrop-cli-test-${Date.now()}.wav`);
  const cliPath = path.join(__dir, '..', 'cli', 'sonicdrop.mjs');
  execFileSync(process.execPath, [cliPath, 'send', 'CLI_ENV_KEY=ok_2026', '--profile', 'harmony', '--encrypt', 'cli-pass-99', '--out', tmpWav], { stdio: 'pipe' });
  const cliOut = execFileSync(process.execPath, [cliPath, 'decode', tmpWav, '--passphrase', 'cli-pass-99'], { encoding: 'utf8' }).trim();
  fs.unlinkSync(tmpWav);
  assert.equal(cliOut, 'CLI_ENV_KEY=ok_2026');
  console.log('PASS  Terminal CLI E2E (HARMONY + AES-256-GCM WAV)       | bit-exact roundtrip');

  // 12. WAV export validity check
  const sampleFrame = await buildFrame({ payloadBytes: te.encode('WAV_TEST') });
  const sampleMod = modulateFrame(sampleFrame.wire, 'SONIC', 48000);
  const wav = encodeWav(sampleMod.pcm, 48000);
  assert.equal(String.fromCharCode(...wav.slice(0, 4)), 'RIFF');
  assert.equal(String.fromCharCode(...wav.slice(8, 12)), 'WAVE');
  assert.equal(wav.length, 44 + sampleMod.pcm.length * 2);
  console.log(`PASS  PCM-16 WAV export validation                       | ${(wav.length / 1024).toFixed(1)} KB valid RIFF/WAVE`);

  console.log('\nALL DSP TESTS PASSED.');
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
