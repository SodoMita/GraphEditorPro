# WebGL renderer performance snapshot

**Run date:** 2026-12-17
**Runtime:** Chromium / ANGLE SwiftShader (software Vulkan renderer), with `EXT_disjoint_timer_query`; `GPU_DISJOINT_EXT=false`.
**Command:**

```sh
BROWSER_DIR=/tmp BENCH_NODES=1000 BENCH_EDGES=2000 BENCH_LABEL_RATIO=0.2 BENCH_CRUD_ITERATIONS=3 node scripts/benchmark-renderer.mjs
```

The renderer benchmark previously forced Chromium into `--single-process --in-process-gpu`, which prevented SwiftShader from initializing here. The launcher now uses Chromium's normal GPU process model. This benchmark measures the **current** renderer only; it is not an A/B comparison against the previous index-buffer implementation.

## Workload and observations

- 1,000 nodes, 2,000 edges, 200 labeled nodes; DPR 1; 1382×662 drawing buffer.
- `gl.getError()` was zero in the measured phases.
- Draws were indexed: 200 indexed draws during camera-pan sampling, 94 during zoom-in, and 67 during zoom-out. Indexed vertex/index counts were 921,678, 299,550, and 181,170 respectively.
- Retained camera-only CPU render time: 0.5 ms median, 0.6 ms p95, 0.8 ms p99. The pass skipped geometry hashing on 60/60 retained frames, but visited 1,000 nodes over the sample (initial/scene bookkeeping).
- SwiftShader GPU-timer p95 for retained camera-only draws: 359 ms (p99 375 ms). This is far below interactive frame rates on the software renderer and should not be generalized to hardware GPUs.
- CRUD GPU pass medians for the edge segment were 270 ms on create, 264 ms on update, and 247 ms on delete. The node-quad pass was about 12–13 ms; text passes were about 11–15 ms median, with p95 around 22–23 ms.
- Zoom-in across raster buckets uploaded about 18.1 million texture pixels (6 `texImage2D` and 16 `texSubImage2D` calls). The text cache reported about 71.3 MB of run-atlas allocation across five pages for this workload.
- The isolated 1,000-label × 12-size text-work phase took 926.5 ms, while rasterizing 42 labels and building geometry 12 times. This is a synthetic cold/cache workload, not a frame-time measurement.

## Follow-up opportunities, in priority order

1. **Cull or spatially batch edge geometry.** The edge pass dominates this software-renderer workload. Current retained draws still submit the large edge segment after camera movement; viewport-aware edge chunks could skip offscreen edges and reduce submitted indices/fragments. Measure on a hardware GPU before selecting chunk size, since SwiftShader exaggerates raster cost.
2. **Reduce text-atlas allocation and zoom-bucket upload churn.** The measured run allocates roughly 71 MB of text run atlases and uploads 18.1 million pixels on zoom-in. Smaller/lazier atlas pages, incremental subimage updates, and avoiding full reraster when possible are promising.
3. **Measure the 16-bit remap path directly.** This run confirms indexed draws and clean GL state, but its scene does not establish the cost of the >65K-index compatibility remap. Add a dedicated large-mesh workload and compare it with the 32-bit-index extension path.
4. **Validate indexed point LOD tradeoffs.** Point LOD now has an EBO as requested, but points have one vertex each and no geometric deduplication; compare EBO generation/upload overhead against a reusable sequential index buffer.
5. **Revisit glyph tessellation simplification.** The CPU tessellation corpus benchmark measured 3.253 ms median / 7.546 ms p95 over 41 repetitions, with 33,748 contour vertices in and out (0% reduction). This corpus is small, but indicates no vertex reduction on that fixture.

These are prioritization signals, not proof of a hardware-GPU bottleneck. Frame-interval samples during scripted mouse input are automation-sensitive; use the isolated render timings and GPU timer queries with that caveat.
