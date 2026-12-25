<div align="center">

# 🔊 SONICDROP

### **Encrypted AirDrop over Sound Waves — Zero Wi-Fi, Zero Bluetooth, Zero Servers, Single HTML File.**

[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-00f5c4?style=flat-square&labelColor=0b0f17)](src/modem.js)
[![Single HTML File](https://img.shields.io/badge/bundle-single%20HTML%20file-00d4ff?style=flat-square&labelColor=0b0f17)](build.mjs)
[![AES-256-GCM](https://img.shields.io/badge/crypto-AES--256--GCM%20WebCrypto-b074ff?style=flat-square&labelColor=0b0f17)](src/modem.js)
[![Reed-Solomon ECC](https://img.shields.io/badge/ECC-Reed--Solomon%20GF(256)-ffb020?style=flat-square&labelColor=0b0f17)](src/modem.js)
[![Offline Air-Gap](https://img.shields.io/badge/network-0%20bytes%20(air--gap)-22c55e?style=flat-square&labelColor=0b0f17)](#try-it-in-10-seconds)
[![MIT License](https://img.shields.io/badge/license-MIT-a855f7?style=flat-square&labelColor=0b0f17)](LICENSE)

<br/>

**Transfer text, SSH keys, secrets, or small binary files between two devices in full Airplane Mode using only speakers and a microphone — optionally locked with authenticated AES-256-GCM encryption so bystanders only hear uncrackable ciphertext.**  
Built from scratch in pure JavaScript, WebAudio, and browser-native WebCrypto with Barker-7 sync, sub-octave orthogonal MFSK, and GF(256) Reed-Solomon error correction that repairs symbols wiped out by mid-air hand claps.

[Live Demo (HTTPS)](https://michaelversluis.github.io/sonicdrop/) · [Try in 10 Seconds](#try-it-in-10-seconds) · [Pipeline](#acoustic-pipeline) · [Profiles & Specs](#acoustic-profiles--technical-specs) · [Verified Benchmarks](#verified-dsp-test-results) · [Why It Works](#why-it-works-over-real-speakers--microphones) · [Hide Data in X Videos](#secret-trick-hide-data-inside-an-x-video)

<br/><br/>

![SONICDROP Acoustic Modem Studio](preview.png)

</div>

---

## Try It in 10 Seconds

No installs, no backend, no build step required to run.

1. **Open `sonicdrop.html`**  
   Double-click `sonicdrop.html` directly from disk (`file://`) — or open `index.html` over GitHub Pages / `localhost` (browsers require HTTPS or `localhost` to grant live microphone permissions on mobile and desktop). Zero network requests are ever made (`NET 0 B`).
2. **Run a Single-Device `⚡ VIRTUAL AIR TEST`**  
   Pick a 1-click preset (**Manifesto**, **SSH Key**, **Wi-Fi QR**, or **SVG File**), keep the default room channel simulator settings (**4% Room Noise**, **18% Wall Echo**, **2 Clap Bursts**, **48k → 44.1k Cross-Device Clock**), and click **`⚡ VIRTUAL AIR TEST`**. Watch the real-time waterfall spectrogram, 34-channel MFSK tone-lock matrix, and live Reed-Solomon byte-repair counter reconstruct the payload bit-for-bit.
3. **Try a Real Two-Device Airplane Mode Transfer**  
   Switch both devices into **Airplane Mode** (Wi-Fi OFF, Bluetooth OFF, cellular OFF). On the receiver, click **`🎙 ARM LIVE MICROPHONE`**. On the sender, type a message or drop a file (≤ 2.5 KB) and hit **`▶ TRANSMIT OVER SPEAKER`**. Watch data jump across open air.
4. **Export & Decode `.WAV`**  
   Click **`↓ EXPORT LOSSLESS .WAV`** to generate a standard 48 kHz mono PCM-16 `.wav` file containing your payload. Drop any recorded audio clip onto **`📂 DECODE .WAV FILE`** — SonicDrop automatically probes all three profiles (`SONIC`, `STEALTH`, `CHORD`) until a valid CRC-16 frame locks.

---

## Acoustic Pipeline

```text
TX (Sender)
  Payload (UTF-8 Text or File <= 2.5 KB)
     │
     ▼
  Deflate-Raw (auto via CompressionStream when smaller)
     │
     ▼
  Optional AES-256-GCM WebCrypto (PBKDF2-SHA256 100k iter · 128b salt · 96b IV · 128b tag + AAD)
     │
     ▼
  CRC-16-CCITT (0x1021) end-to-end integrity tag
     │
     ▼
  Systematic Reed-Solomon over GF(256) (poly 0x11D)
     ├─ Header (4 B + CRC-8) ──▶ RS(8,4)   [repairs up to 2 corrupted bytes]
     └─ Body   (24 B chunks) ──▶ RS(32,24) [repairs up to 4 corrupted bytes/block]
     │
     ▼
  Barker-7 Sync Preamble [+1, +1, +1, -1, -1, +1, -1]
     │
     ▼
  Sub-Octave Orthogonal MFSK (Tukey raised-cosine taper)
     │
     ▼
  ═══════════  AIR (Speaker -> Mic)  or  48 kHz PCM-16 .WAV  ═══════════
     │
     ▼
RX (Receiver)
  Raw Mic Bypass (AEC=off, NS=off, AGC=off) -> 1st-Order Pre-Emphasis (0.90)
     │
     ▼
  4 ms Sliding Goertzel Cross-Correlation -> Barker-7 Peak-Lock (+/-2 ms)
     │
     ▼
  2-Cycle Orthogonal Goertzel Demodulator -> Streaming RS Block Decoder
     │
     ▼
  Berlekamp-Massey + Chien Search + Forney Algorithm (Mid-Air Byte Repair)
     │
     ▼
  CRC-16-CCITT Check -> Optional AES-256-GCM Decrypt / Vault Card -> Inflate-Raw -> Verified Payload
```

---

## Acoustic Profiles & Technical Specs

All three modulation profiles are defined in [`src/modem.js`](src/modem.js) and share a 7-symbol Barker-7 preamble (`[+1, +1, +1, -1, -1, +1, -1]`), 2-cycle exact-integer Goertzel windows, and systematic `RS(8,4)` + `RS(32,24)` forward error correction.

| Profile | Band (`sync0` – `sync1`) | Tone Spacing (`Δf`) | Modulation | Symbol Duration (Window / Taper) | Raw Wire Speed | 2nd-Harmonic Guard (`f_max < 2·f_min`) | Best For |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`SONIC`** | **2.04 – 4.02 kHz**<br>Low: `2100–3000 Hz`<br>High: `3060–3960 Hz` | `60 Hz` | **Dual-tone MFSK**<br>32 data tones<br>1 byte / symbol | `48 ms`<br>(`33.33 ms` win · `5 ms` taper) | **20.8 B/s**<br>(`~167 bps`) | `4.02 < 4.08 kHz`<br>✅ Zero collision | Default audible sci-fi chirp · Fast, room-proof, survives X/YouTube audio |
| **`STEALTH`** | **16.05 – 18.53 kHz**<br>Low: `16125–17250 Hz`<br>High: `17325–18450 Hz` | `75 Hz` | **Dual-tone MFSK**<br>32 data tones<br>1 byte / symbol | `42 ms`<br>(`26.67 ms` win · `4.5 ms` taper) | **23.8 B/s**<br>(`~190 bps`) | `18.53 < 32.10 kHz`<br>✅ Zero collision | Near-ultrasonic transfers · Virtually silent to most adult ears (desk range) |
| **`CHORD`** | **1.32 – 2.34 kHz**<br>16 tones: `1380–2280 Hz` | `60 Hz` | **Single-tone MFSK**<br>16 data tones<br>1 nibble / symbol | `48 ms`<br>(`33.33 ms` win · `5 ms` taper) | **10.4 B/s**<br>(`~83 bps`) | `2.34 < 2.64 kHz`<br>✅ Zero collision | Long-range, noisy rooms, cheap speakers, and heavy lossy re-encoding |

**Framing & Integrity Details:**
- **Header:** 4 bytes `[version|flags, lenHi, lenLo, CRC-8]` protected by `RS(8,4)` (tolerates up to 2 corrupted header bytes).
- **Body:** Split into up-to-24-byte blocks protected by `RS(32,24)` (8 parity bytes per block → repairs up to **4 completely obliterated bytes per block**), guarded end-to-end by **CRC-16-CCITT**.
- **Encryption (Optional, Zero Dependencies):** Enter any passphrase to encrypt payloads via browser-native **WebCrypto `AES-256-GCM`** (`PBKDF2-HMAC-SHA256`, `100,000` iterations, random 128-bit salt, random 96-bit IV, 128-bit authentication tag, header flags bound as AAD). Receivers without the passphrase receive a **locked ciphertext vault card** that can be decrypted on demand — wrong passphrases or spoofed frames are rejected by the GCM auth tag.
- **Payload Capacity:** Up to `4096 B` wire body (`2.5 KB` file drop limit in the UI, with automatic raw Deflate compression).

---

## Why It Works Over Real Speakers & Microphones

Most browser acoustic demos work in clean unit tests and collapse the second they hit a laptop speaker and an iPhone microphone. SonicDrop is engineered specifically around real consumer audio hardware:

- **Raw Microphone Bypass (`echoCancellation: false`, `noiseSuppression: false`, `autoGainControl: false`)**  
  Browser voice-call DSP aggressively notches out narrowband tones as "acoustic feedback" and pumps gain between symbols. SonicDrop explicitly disables AEC, NS, and AGC, capturing raw mono PCM via an inlined `AudioWorklet` (with an automatic `ScriptProcessorNode` fallback when opened over `file://`).
- **Sub-Octave Zero 2nd-Harmonic Spacing (`f_max < 2 · f_min`)**  
  Tiny laptop and phone speakers produce heavy 2nd-harmonic distortion (`2f`) at normal volume. By packing every sync and data tone strictly inside a single octave (`4020 Hz < 2 × 2040 Hz = 4080 Hz` in `SONIC`, `2340 Hz < 2640 Hz` in `CHORD`), **every 2nd harmonic lands completely above the receiver band** — eliminating self-interference.
- **Exact Cross-Sample-Rate Orthogonality (`gcd(44100, 48000) = 300 Hz`)**  
  MacBooks, Android phones, and iPhones routinely run mismatched hardware rates (`48 kHz` vs `44.1 kHz`). Because both `Δf = 60 Hz` and `Δf = 75 Hz` evenly divide `gcd(44100, 48000) = 300 Hz`, a 2-cycle Goertzel DFT window (`33.33 ms` / `26.67 ms`) spans an **exact integer number of samples** (`1600`/`1470` or `1280`/`1176`) on *both* sample rates — giving textbook zero spectral leakage between adjacent frequency bins with no window-mismatch bleed.
- **Barker-7 Peak-Lock (~17 dB Peak-to-Sidelobe Ratio) + Pre-Emphasis**  
  A 1st-order pre-emphasis filter (`y[n] = x[n] - 0.90·x[n-1]`) crushes `<1 kHz` HVAC rumble, speech fundamentals, and desk bumps. Then a 4 ms sliding Goertzel cross-correlator hunts for the 7-symbol Barker-7 pattern whose autocorrelation sidelobes never exceed `1/7` (`-16.9 dB`), locking onto symbol boundaries within `±2 ms` while keeping 7+ ms guard margins on both sides of every symbol to absorb room wall echo.

---

## Verified DSP Test Results

Run the built-in Node.js verification suite yourself with `node tests/modem.test.mjs` (zero test dependencies):

```text
=== SONICDROP DSP VERIFICATION SUITE ===

PASS  Reed-Solomon GF(256) 500x fuzz (1-4 byte errors)   | 100% bit-exact recovery
PASS  Clean loopback (UTF-8 + Emoji)                   | SONIC   | 5.24s | SNR 40.0dB | RS repaired: 0B
PASS  Stealth ultrasonic loopback (16-18.5 kHz)        | STEALTH | 3.14s | SNR 40.0dB | RS repaired: 0B
PASS  Long-range single-tone CHORD loopback            | CHORD   | 8.60s | SNR 40.0dB | RS repaired: 0B
PASS  48kHz MacBook -> 44.1kHz iPhone + Room Noise/Echo | SONIC   | 6.49s | SNR 30.3dB | RS repaired: 0B
PASS  Harsh room + 2 loud claps (RS mid-air repair!)   | SONIC   | 6.20s | SNR 33.7dB | RS repaired: 2B | DEFLATE
PASS  Binary file transfer (SVG + Deflate + Room)      | SONIC   | 11.48s | SNR 37.4dB | RS repaired: 0B | DEFLATE
PASS  3.0s broadband room noise rejection                | 0 false triggers
PASS  AES-256-GCM + 48k->44.1k + 2 claps + Vault Unlock  | SONIC   | 8.46s | SNR 32.6dB | RS repaired: 2B | GCM AUTH OK
PASS  PCM-16 WAV export validation                       | 167.3 KB valid RIFF/WAVE

ALL DSP TESTS PASSED.
```

Highlights from the suite:
- **500× Reed-Solomon GF(256) Fuzz Test:** Random 1–4 byte corruptions per block → **100% bit-exact recovery**.
- **48 kHz MacBook → 44.1 kHz iPhone + Room Reverb & Noise:** Cross-sample-rate transfer with 12 ms wall echo (`0.22` gain), 5% room noise, and 67 ms jitter → **30.3 dB SNR, 0 byte errors**.
- **Harsh Room + 2 Loud Broadband Claps:** Two 42 ms full-amplitude noise bursts completely obliterating mid-frame symbols → **Reed-Solomon repaired 2 corrupted bytes mid-air with 100% CRC-16 match**.
- **Authenticated AES-256-GCM Over Noisy Air + Claps:** Verified zero plaintext leakage on the wire, 2 corrupted ciphertext bytes repaired mid-air by Reed-Solomon, wrong passphrase rejected by the 128-bit GCM auth tag, and exact vault decryption with the matching passphrase.
- **Binary SVG File Transfer + Deflate:** End-to-end binary file packing, raw Deflate compression, cross-rate room channel, and bit-exact file unpack.
- **3.0s Broadband Noise Rejection:** **0 false triggers** under heavy (`0.35` RMS) continuous room noise.

---

## Secret Trick: Hide Data Inside an X Video

You can embed real, decodable SonicDrop messages inside **X (Twitter) videos, YouTube clips, podcasts, or voice notes**:

1. Select **`SONIC`** (`2.04–4.02 kHz`) or **`CHORD`** (`1.32–2.34 kHz`).
   > **Tip:** Avoid `STEALTH` (`16–18.5 kHz`) for social media uploads — X, YouTube, and WhatsApp re-encode audio with AAC/Opus low-pass filters around `15–16 kHz`. Both `SONIC` and `CHORD` sit squarely inside the vocal passband that every platform preserves cleanly.
2. Type your secret (an invite code, private URL, puzzle clue, or promo key) and click **`↓ EXPORT LOSSLESS .WAV`**.
3. Drop the `.wav` onto your video's audio track (even mixed quietly under a short visual bumper).
4. Post the video — anyone watching can open SonicDrop on their phone, tap **`🎙 ARM LIVE MICROPHONE`**, and point their phone at the playing tweet to pull the verified secret straight out of the air.

---

## Development, Build & Project Structure

SonicDrop is authored as clean ES modules in `src/` and compiled with zero dependencies into a single portable HTML file.

```text
sonicdrop/
├── src/
│   ├── modem.js         # Zero-dep DSP engine: GF(256) RS, CRC-8/16, MFSK, Goertzel, WAV, Room Sim
│   ├── app.js           # WebAudio TX/RX, AudioWorklet capture, live waterfall & 34-ch tone matrix
│   ├── ui.css           # Studio dark HUD & responsive two-deck layout
│   └── template.html    # Standalone HTML shell
├── tests/
│   └── modem.test.mjs   # Node.js DSP & acoustic channel verification suite
├── build.mjs            # Compiles src/ -> sonicdrop.html & index.html
├── sonicdrop.html       # Self-contained single-file release artifact
├── index.html           # Identical copy ready for GitHub Pages
└── LICENSE              # MIT
```

### Build & Test Commands

Requires **Node.js 18+** (uses built-in `CompressionStream` and `node:assert/strict` — zero `npm install` needed).

```bash
# Run the full DSP & Reed-Solomon verification suite
node tests/modem.test.mjs

# Compile src/ into standalone sonicdrop.html & index.html
node build.mjs
```

### Local HTTPS / Mobile Testing Note

Opening `sonicdrop.html` via `file://` works offline immediately for **Speaker TX**, **`⚡ VIRTUAL AIR TEST`**, **`.WAV` Export**, and **`.WAV` Decode**. For **live microphone capture** on phones or browsers that enforce Secure Contexts for `getUserMedia`, serve the folder over `localhost` or enable **GitHub Pages** on `index.html`:

```bash
# Quick local server for desktop testing
npx serve .
# or: python3 -m http.server 8080
```

---

## License

Released under the [MIT License](LICENSE). Built to prove how far pure math and a single HTML file can go without a single packet touching the network.
