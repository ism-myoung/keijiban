# Keijiban (掲示板) — App Icon & Favicon: Retro BBS CRT

Selected direction: **Concept 3 — Retro BBS CRT (端末・ドット)** with **Full-Frame Monitor**.

![Retro BBS CRT Full-Frame Master](./keijiban-crt-frame.png)

> Open the interactive preview sheet with browser tabs & dock simulation:  
> **[design/preview.html](./preview.html)** (`open design/preview.html`)

---

## 1. Framing: Edge-to-Edge Monitor

- **Zero Margin / Edge-to-Edge**: The CRT monitor bezel fills the entire square canvas from edge to edge (0px outer margin).
- **No Background Artifacts**: Eliminates the white background box that macOS Dock / Chrome PWA injects behind icons with transparent corners.
- **Screen Focus**: Maximizes the curved CRT glass tube, amber prompt `>> kb`, and phosphor green cursor `_`.
- **Natural Squircle Cropping**: When macOS or mobile platforms apply their standard rounded squircle mask, the dark monitor bezel seamlessly absorbs the cut with no extraneous white or black margins.

---

## 2. Production Icon Assets in Repo

### Web App Assets (`web/public/`)
These are bundled automatically into `dist/web/` during `npm run build`:

| Asset File | Size | Role |
|---|---|---|
| [`web/public/favicon.png`](../web/public/favicon.png) | 32×32 px | Standard & Retina browser favicon (Full-frame CRT) |
| [`web/public/apple-touch-icon.png`](../web/public/apple-touch-icon.png) | 180×180 px | iOS / iPadOS / macOS dock icon (Full-frame CRT) |
| [`web/public/icon-192.png`](../web/public/icon-192.png) | 192×192 px | Android / PWA mobile launcher |
| [`web/public/icon-512.png`](../web/public/icon-512.png) | 512×512 px | PWA splash & high-res display |

### Master Design Assets (`design/`)
| Asset File | Resolution | Description |
|---|---|---|
| [`design/keijiban-crt-frame.png`](./keijiban-crt-frame.png) | 512×512 px | Master full-frame CRT monitor artwork |
| [`design/icon-512.png`](./icon-512.png) | 512×512 px | Desktop app / macOS package icon |
| [`design/icon-192.png`](./icon-192.png) | 192×192 px | Medium resolution icon |
| [`design/apple-touch-icon.png`](./apple-touch-icon.png) | 180×180 px | Apple touch icon |
| [`design/favicon-64.png`](./favicon-64.png) | 64×64 px | High-DPI tab / taskbar icon |
| [`design/favicon-32.png`](./favicon-32.png) | 32×32 px | 32px favicon |
| [`design/favicon-16.png`](./favicon-16.png) | 16×16 px | 16px micro favicon |

---

## 3. Web Integration

Included directly in [web/index.html](../web/index.html):
```html
<link rel="icon" type="image/png" sizes="32x32" href="/favicon.png" />
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png" />
```
