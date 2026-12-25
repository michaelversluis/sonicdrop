#!/usr/bin/env node
/**
 * SONICDROP Terminal CLI (Zero Dependencies)
 *
 * Examples:
 *   cat .env | node cli/sonicdrop.mjs send --encrypt --play
 *   node cli/sonicdrop.mjs send "WIFI:T:WPA;S:Office;P:secret;;" --profile harmony --out wifi.wav
 *   node cli/sonicdrop.mjs decode wifi.wav --passphrase "amber-falcon-92-cedar"
 *   node cli/sonicdrop.mjs ping --play
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  PROFILES,
  PAYLOAD_TYPES,
  packFilePayload,
  buildFrame,
  modulateFrame,
  encodeWav,
  MultiBandDemodulator,
  SonicDemodulator,
  unlockEncryptedPacket,
  generateRoomCode,
} from '../src/modem.js';

const te = new TextEncoder();

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  const pos = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      pos.push(a);
    }
  }
  return { cmd, flags, pos };
}

function readStdin() {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve(null);
    const chunks = [];
    process.stdin.on('data', (c) => chunks.push(c));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

function playWavFile(wavPath) {
  const plat = process.platform;
  if (plat === 'darwin') {
    execFileSync('afplay', [wavPath], { stdio: 'inherit' });
  } else if (plat === 'linux') {
    try {
      execFileSync('aplay', ['-q', wavPath], { stdio: 'inherit' });
    } catch {
      execFileSync('paplay', [wavPath], { stdio: 'inherit' });
    }
  } else {
    throw new Error(`Direct --play is supported on macOS (afplay) and Linux (aplay/paplay). Use --out to save .wav on ${plat}.`);
  }
}

function parseWavPcm(buf) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (String.fromCharCode(...buf.subarray(0, 4)) !== 'RIFF' || String.fromCharCode(...buf.subarray(8, 12)) !== 'WAVE') {
    throw new Error('Not a valid RIFF/WAVE file');
  }
  let off = 12;
  let sampleRate = 48000;
  let channels = 1;
  let bitsPerSample = 16;
  let dataStart = -1;
  let dataLen = 0;

  while (off + 8 <= buf.length) {
    const id = String.fromCharCode(...buf.subarray(off, off + 4));
    const size = view.getUint32(off + 4, true);
    if (id === 'fmt ') {
      channels = view.getUint16(off + 10, true);
      sampleRate = view.getUint32(off + 12, true);
      bitsPerSample = view.getUint16(off + 22, true);
    } else if (id === 'data') {
      dataStart = off + 8;
      dataLen = Math.min(size, buf.length - dataStart);
      break;
    }
    off += 8 + size + (size & 1);
  }
  if (dataStart < 0 || bitsPerSample !== 16) {
    throw new Error(`Unsupported WAV format (expected 16-bit PCM, got ${bitsPerSample}-bit)`);
  }

  const numFrames = Math.floor(dataLen / (2 * channels));
  const pcm = new Float32Array(numFrames);
  for (let i = 0; i < numFrames; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels; ch++) {
      sum += view.getInt16(dataStart + (i * channels + ch) * 2, true) / 32768;
    }
    pcm[i] = sum / channels;
  }
  return { pcm, sampleRate };
}

function printUsage() {
  console.log(`
SONICDROP CLI v1.2 — Encrypted AirDrop over Sound Waves (Zero Dependencies)

Usage:
  cat .env | node cli/sonicdrop.mjs send [options]
  node cli/sonicdrop.mjs send "message" [--profile sonic|harmony|stealth|chord] [--encrypt [pass]] [--file path] [--out file.wav] [--play]
  node cli/sonicdrop.mjs decode <file.wav> [--passphrase <pass>] [--profile auto|sonic|harmony|stealth|chord]
  node cli/sonicdrop.mjs ping [--profile sonic|harmony|stealth|chord] [--play] [--out ping.wav]
`.trim());
}

async function main() {
  const { cmd, flags, pos } = parseArgs(process.argv.slice(2));
  if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    printUsage();
    return;
  }

  const profileId = String(flags.profile || 'SONIC').toUpperCase();

  if (cmd === 'send' || cmd === 'ping') {
    if (!PROFILES[profileId]) {
      throw new Error(`Unknown profile "${profileId}". Valid: ${Object.keys(PROFILES).join(', ')}`);
    }

    let type = PAYLOAD_TYPES.TEXT;
    let payloadBytes;

    if (cmd === 'ping') {
      type = PAYLOAD_TYPES.PING;
      payloadBytes = te.encode('PING');
    } else if (flags.file) {
      const fpath = String(flags.file);
      const data = new Uint8Array(fs.readFileSync(fpath));
      type = PAYLOAD_TYPES.FILE;
      payloadBytes = packFilePayload(path.basename(fpath), 'application/octet-stream', data);
    } else if (pos.length > 0) {
      payloadBytes = te.encode(pos.join(' '));
    } else {
      const stdinBuf = await readStdin();
      if (!stdinBuf || stdinBuf.length === 0) {
        throw new Error('Provide text argument, --file <path>, or pipe via stdin.');
      }
      payloadBytes = new Uint8Array(stdinBuf);
    }

    let passphrase = '';
    if (flags.encrypt === true) {
      passphrase = generateRoomCode();
      console.error(`🔒 Generated AES-256-GCM Room Code: ${passphrase}`);
    } else if (typeof flags.encrypt === 'string') {
      passphrase = flags.encrypt;
    } else if (typeof flags.passphrase === 'string') {
      passphrase = flags.passphrase;
    }

    const frame = await buildFrame({
      type,
      payloadBytes,
      compress: cmd !== 'ping',
      passphrase,
    });

    const sr = 48000;
    const mod = modulateFrame(frame.wire, profileId, sr);
    const wav = encodeWav(mod.pcm, sr);

    const outPath = typeof flags.out === 'string'
      ? flags.out
      : path.join(os.tmpdir(), `sonicdrop-${Date.now()}.wav`);

    fs.writeFileSync(outPath, wav);
    console.error(
      `🔊 SONICDROP ${cmd.toUpperCase()} | Profile: ${profileId} | ${frame.rawLength}B -> ${frame.totalWireBytes}B wire` +
      `${frame.compressed ? ' · Deflate' : ''}${frame.encrypted ? ' · 🔒 AES-256-GCM' : ''} | ${mod.durationSec.toFixed(2)}s`
    );

    if (typeof flags.out === 'string') {
      console.error(`   Saved WAV: ${outPath} (${(wav.length / 1024).toFixed(1)} KB)`);
    }
    if (flags.play || typeof flags.out !== 'string') {
      console.error('   Playing over speakers...');
      playWavFile(outPath);
      if (typeof flags.out !== 'string') {
        try { fs.unlinkSync(outPath); } catch {}
      }
      console.error('   ✓ Transmission finished.');
    }
    return;
  }

  if (cmd === 'decode') {
    const wavFile = pos[0];
    if (!wavFile) throw new Error('Usage: node cli/sonicdrop.mjs decode <file.wav> [--passphrase <pass>]');
    const raw = fs.readFileSync(wavFile);
    const { pcm, sampleRate } = parseWavPcm(raw);
    const pass = typeof flags.passphrase === 'string' ? flags.passphrase : (typeof flags.decrypt === 'string' ? flags.decrypt : '');

    let decoded = null;
    const cb = {
      getPassphrase: () => pass,
      onPacket: (p) => { decoded = p; },
    };

    const demod = profileId === 'AUTO' || !flags.profile
      ? new MultiBandDemodulator(sampleRate, cb)
      : new SonicDemodulator(profileId, sampleRate, cb);

    for (let i = 0; i < pcm.length; i += 2048) {
      demod.pushSamples(pcm.subarray(i, Math.min(i + 2048, pcm.length)));
    }
    demod.pushSamples(new Float32Array(Math.round(sampleRate * 0.3)));
    await new Promise((r) => setTimeout(r, 60));

    if (!decoded || !decoded.ok) {
      console.error('✕ No valid SonicDrop frame decoded from WAV.');
      process.exit(1);
    }

    if (decoded.encrypted && decoded.locked) {
      if (pass) {
        try {
          decoded = await unlockEncryptedPacket(decoded, pass);
        } catch {
          console.error('✕ Wrong passphrase or tampered AES-256-GCM authentication tag.');
          process.exit(2);
        }
      } else {
        console.error(`🔒 Locked AES-256-GCM vault (${decoded.ciphertext.length} B). Re-run with --passphrase <code >.`);
        process.exit(2);
      }
    }

    console.error(
      `✓ VERIFIED (${decoded.profile}) | SNR ${decoded.avgSnrDb.toFixed(1)} dB | ` +
      `RS repaired: ${decoded.repairedBytes}B${decoded.decrypted ? ' | 🔒 AES-256-GCM AUTHENTICATED' : ''}`
    );

    if (decoded.type === PAYLOAD_TYPES.FILE && decoded.file) {
      const savePath = typeof flags.out === 'string' ? flags.out : decoded.file.filename;
      fs.writeFileSync(savePath, decoded.file.data);
      console.error(`   Extracted file: ${savePath} (${decoded.file.data.length} B)`);
    } else if (decoded.type === PAYLOAD_TYPES.PING) {
      console.log(`PING OK (${decoded.avgSnrDb.toFixed(1)} dB SNR)`);
    } else {
      process.stdout.write(decoded.text || '');
      if (decoded.text && !decoded.text.endsWith('\n')) process.stdout.write('\n');
    }
    return;
  }

  printUsage();
  process.exit(1);
}

main().catch((err) => {
  console.error(`Error: ${err.message}`);
  process.exit(1);
});
