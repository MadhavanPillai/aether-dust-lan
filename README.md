# Aether Dust LAN ✨

A lightweight, zero-cloud **3D Stardust Floor** experience hosted on your **Laptop**, rendered smoothly on your **TV browser**, and controlled via your **Phone's low-resolution camera** over **UDP-like WebRTC DataChannels**.

Wave your hand to drag flowing, luminous ribbons of stardust through 3D space (inspired by Dumbledore's water manipulation in the Ministry of Magic), pinch or close your fist to gather a levitating orb, and hear velocity-reactive crystalline jingling chimes directly on your TV.

## Highlights

- **Same LAN Architecture as Duck Hunt LAN**: Local Node.js HTTPS/WS signaling server on your Laptop (`iceServers: []`, zero cloud relay, auto-detected LAN IPv4, 4-char room code, scannable QR code).
- **Low-Resolution Mobile Capture + UDP-Like Relay**:
  - Captures at `320×240` (or `256×192` Ultra-Fast mode) for fluent mobile MediaPipe FPS.
  - Streams compact hand motion & 11-joint pose packets over an unordered, zero-retransmit WebRTC DataChannel (`{ ordered: false, maxRetransmits: 0 }`) with backpressure dropping so stale frames never queue up.
- **Front & Back Camera Switching + Bottom-Center TV Calibration**:
  - Switch between **Front (`user`, mirrored)** and **Back (`environment`, unmirrored)** cameras anytime.
  - Includes a one-tap **Bottom-Center TV Preset** (compensating for upward camera tilt when propped centered beneath the TV) plus a **5-Point Projective Homography Wizard** (4 corners + center), saved per camera facing mode.
- **Dense 3D Stardust Floor & Lightweight TV Engine**:
  - Pure WebGL single-pass additive-glow point sprites (no heavy framework or multi-pass bloom overhead) with capped DPR (`<= 1.5`) and `12k / 22k / 34k` density presets for locked 60 FPS on Smart TV browsers.
- **Dumbledore Fluid Drag Physics & Toggleable Patronus**:
  - **Open Hand Sweep**: Viscous fluid advection + curl-vortex lift pulls luminous stardust ribbons along your hand's path before cascading back to the floor.
  - **Pinch / Closed Fist**: Gathers surrounding stardust into a swirling, levitating 3D orb that follows your hand and releases with momentum.
  - **Patronus Cast (ON / OFF)**: Upward flick (or `Space` / double-click on TV) casts a silver-cyan shockwave crest—can be switched **OFF** anytime from either the TV HUD or Phone controller.
- **Small Transparent 3D Hand Cursor**: Shows *only* a subtle, semi-transparent skeletal hand silhouette moving inside the 3D space—no camera video is ever displayed on the TV.
- **Procedural TV Jingling Audio**: Zero-dependency Web Audio crystalline wind-chime synthesizer modulated by hand drag speed and stirred particle energy, with a TV-remote-friendly (`OK / Enter`) audio unlock overlay.

---

## Quick Start

### 1. Install dependencies (on your Laptop)
Requires **Node.js 18+** (tested on Node 22).

```bash
npm install
```

### 2. Start the Local Server
**Dual HTTP + HTTPS mode (default & recommended — zero certificate errors on Smart TVs + HTTPS camera support on Phones):**

```bash
npm start
```

- **TV Browser (HTTP — no certificate warning)**: `http://<LAPTOP-LAN-IP>:3000/tv?room=<ROOM>`
- **Phone Controller (HTTPS — for mobile camera)**: `https://<LAPTOP-LAN-IP>:3443/phone?room=<ROOM>` (scan the QR code and accept the local self-signed cert once on your phone)
- **Laptop Hub (optional)**: `http://localhost:3000/laptop?room=<ROOM>`

Optional CLI flags:
```bash
node server/index.js --port 3000 --https-port 3443 --room DUST
node server/index.js --http --port 3000 --room DUST
```

### 3. Open Each Device (Same Wi-Fi)
1. **TV Browser**: Open `http://<LAPTOP-LAN-IP>:3000/tv?room=<ROOM>` (no certificate error!), press **OK / Enter** (or click **Enter & Enable TV Sound**), and tap **Fullscreen**.
2. **Phone Controller**: Scan the QR code shown in the terminal or TV **Phone QR** modal (opens `https://<LAPTOP-LAN-IP>:3443/phone?room=<ROOM>`), prop the phone at the **bottom center of the TV**, and tap **Start Front Camera**.
3. **Laptop Hub (optional)**: Open `http://localhost:3000/laptop?room=<ROOM>` to test UDP streaming with the Mouse Test Pad or Laptop Webcam.

---

## Running Tests

```bash
npm test
```
