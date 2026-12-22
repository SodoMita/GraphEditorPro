# WebGL vertex-color vs texture-color benchmark

**Run:** `BROWSER_DIR=/tmp POLYGONS=1000000 SAMPLES=11 WARMUP=2 node scripts/benchmark-color-storage.mjs`
**Runtime:** Chromium with ANGLE/SwiftShader (`ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)`), 1280×720 canvas. `EXT_disjoint_timer_query` was available and `GPU_DISJOINT_EXT` was false.

## Workload and equivalence

Both variants draw the same one million deterministic triangles (three vertices each), at identical positions, with one opaque flat color per triangle. The vertex-color shader reads an RGBA float attribute; the texture-color shader samples the triangle's RGBA8 texel using a repeated UV. Blend, depth, and dithering are disabled. Full-frame `readPixels` hashes matched (`a1fd0b45` for both), and `gl.getError()` returned zero.

The benchmark uses a single `drawArrays(TRIANGLES, 0, 3,000,000)` call per sample. GPU time is measured with `EXT_disjoint_timer_query`. CPU-side buffer/texture upload call durations are reported separately and are **not** GPU-completion timings.

## Results

| Color source | GPU median / p95 | Vertex buffer | Color texture | Total color-data storage |
|---|---:|---:|---:|---:|
| Per-vertex RGBA float | 255.782 / 276.975 ms | 72,000,000 B | — | 72,000,000 B |
| RGBA8 texture lookup | 255.529 / 265.842 ms | 48,000,000 B | 4,014,080 B (4096×245) | 52,014,080 B |

Median GPU time was effectively tied in this run: texture lookup was about **0.1% faster**, too small to treat as a meaningful performance win. The p95 was about **4.0% lower** for texture color, but this small sample still shows visible run-to-run variation. Texture color reduced the geometry VBO by **24 MB (33.3%)**; including the lookup texture, total color-data storage fell by **19.99 MB (27.8%)**.

CPU-side upload-call durations were 129.1 ms for the vertex-color VBO and 50.8 ms + 3.3 ms for the texture-color VBO and texture. These figures are time spent in the respective WebGL upload calls—not confirmed transfer completion—so treat them as API-side staging cost, not a definitive upload-time comparison.

## Interpretation

The output is pixel-identical for this workload, and texture color materially reduces color/vertex storage. This single SwiftShader software-renderer run does **not** establish a GPU speed advantage for either approach. Hardware-GPU testing would be needed before choosing texture color for speed; the demonstrated benefit here is lower VBO/storage cost. The benchmark uses float RGBA vertex colors to match the current backend's attribute format; packed-byte vertex colors would be a separate useful A/B.

Benchmark source: `scripts/benchmark-color-storage.mjs`. It prints raw JSON and supports `POLYGONS`, `SAMPLES`, `WARMUP`, `WIDTH`, and `HEIGHT` overrides.
