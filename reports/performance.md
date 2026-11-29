# Performance — Phase 1 build (2026-11-30)

Measured with `npm run build && npm run perf -- --gpu` (`scripts/perf.mjs`): headless Microsoft Edge, phone viewport 393 × 851 @ 2.75×, touch. The run plays the real flow: choose para → offers → take an order → ride with the camera following the rider.

| Setting | First load (map visible) | Transfer at that point | Offers shown | Riding FPS (avg / p95 frame) |
|---|---|---|---|---|
| **4× CPU slowdown + slow 4G** (1.6 Mbit/s, 150 ms RTT), GPU (AMD Radeon iGPU, D3D11) | **8.1 s** | **976 KB** | 15.8 s after start (includes onboarding taps) | **59.7 fps / 16.8 ms** |
| No throttling, GPU | 1.0 s | 1.5 MB | 6.3 s | 60.0 fps / 16.9 ms |
| No throttling, software GL (SwiftShader, no GPU) | 1.7 s | 1.5 MB | 7.1 s | 14 fps / 84 ms (worst case: no GPU at all) |

## Budget check
- **Game shell** (HTML + JS + CSS + Bangla/Latin font subsets + MapLibre worker), gzip: ~0.6 MB. Budget 3 MB ✅
- **Map data streams lazily:** z10–12 base archive 0.54 MB at start, then 0.2–1.2 MB per area archive only when you zoom into that area. All 10 archives together are 6.0 MB for the whole city.
- **Routing graph** loads per 0.04° cell (≤ 0.4 MB each) in a Web Worker, only around the current trip.
- **places.json** (0.5 MB gz) is fetched after the map is visible, because it's needed only for orders.

## Caveats (honest)
- This is desktop hardware with CPU throttling, not a real low-end Android phone. The GPU here is stronger than a budget phone's. The software-GL row is the pessimistic bound. **A real-phone run is still to do** (open the link on your phone; the journal shows no FPS yet).
- On the artifact link, binary data is stored as base64 text (the host serves only text/web types). That makes those files about 33 % bigger before compression; hosts normally gzip text, which recovers most of it.
