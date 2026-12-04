# AppImage memory investigation

Compared the existing local build and downloaded v0.1.1 release on the same Ubuntu 26.04 host, with isolated XDG config/cache directories and an empty plans directory. Values below are RSS of the main process only, not the complete application process tree.

| Artifact | Main process RSS |
| --- | ---: |
| Local release binary (built 2026-12-04 09:25 +05) | 193708 KiB |
| Extracted v0.1.1 AppImage | 191348 KiB |
| Local 0.1.0 AppImage | about 196684 KiB |

Both local binary and release AppImage dynamically import the WebKit cache setters. An LD_PRELOAD diagnostic wrapper intercepted the calls and read back the resulting values: cache_model=0 (DocumentViewer), page_cache=0. The same calls were observed in the local AppImage. Thus the optimization is present AND applied in both packages. DocumentViewer is a runtime cache policy, not a smaller WebKit compilation mode.

System WebKitGTK and the release-bundled WebKitGTK both report 2.52.6. The release includes its own WebKit and JavaScriptCore, while the bare local executable loads system libraries.

The initial local/release measurements also had separate WebKitNetworkProcess and WebKitWebProcess children. The process-name filter in the user's screenshot does not show these, so the main process value is not a measurement of total app RAM. Main-process PSS in the initial run was 69296/88967 KiB (local/release); these vary with library sharing.

The reported historical 20 MiB local AppImage result has not been reproduced. Do not claim a tenfold release regression or change packaging/cache flags without reproducing it. Need the exact local artifact and conditions in which it still shows 20 MiB, or a fresh measurement of the existing local AppImage on the same monitor.

Rebuilding via pnpm was attempted but stopped before compilation: pnpm attempted a modules reinstall and refused to purge without a TTY. Existing local artifacts were left intact. No application behavior has been changed.

## Resolved measurement discrepancy

A normal mounted local AppImage launch creates a separate AppImage runtime/FUSE process named `Chasing Plans_0...`: measured RSS 19404 KiB. Its actual GUI process is `chasing-plans` from `/tmp/.mount_ChasinDLIBIa/usr/bin/chasing-plans`: RSS 197364 KiB. Separate WebKit children also exist. The user's 19.71 MB screenshot selects the AppImage runtime, whereas the original 197.20 MB screenshot selects the GUI process. Thus the apparent tenfold local/release difference comes from comparing different processes, not a missing DocumentViewer optimization. Reducing actual total memory to 20 MB has not been achieved.

## Launch options experiment

Short sequential runs of extracted release v0.1.1, empty plans, isolated XDG directories, ~8 seconds after start. PSS includes the main process, WebKitNetworkProcess and WebKitWebProcess; process-group membership used to select only the test instance. One run per variant, not a statistical benchmark or UI correctness check.

| Launch mode | Total PSS KiB | Main RSS KiB | Web process PSS KiB |
| --- | ---: | ---: | ---: |
| Default | 296499 | 187940 | 188504 |
| WEBKIT_DISABLE_COMPOSITING_MODE=1 | 213483 | 189568 | 102444 |
| JSC_useJIT=false | 304130 | 191152 | 194764 |

Disabling compositing reduced total PSS by ~28% in this sample, primarily in the web process. Main-process RSS was essentially unchanged. JIT disabling did not show a benefit. No option was made permanent. Rendering correctness, loaded plans, CPU load and longer sessions still need comparison before making software rendering the default.

Primary references:
- https://trac.webkit.org/wiki/EnvironmentVariables
- https://webkitgtk.org/reference/webkit2gtk/stable/property.Settings.hardware-acceleration-policy.html
- https://webkitgtk.org/reference/webkit2gtk/2.42.5/struct.MemoryPressureSettings.html
- https://webkitgtk.org/reference/webkit2gtk/2.42.3/property.WebContext.memory-pressure-settings.html
- https://v2.tauri.app/concept/size/

## Main process smaps breakdown

Read `/proc/<pid>/smaps` for extracted release AppImage's GUI process, 8 seconds after start with empty plans and isolated configuration. RSS=188160 KiB (183.75 MiB); PSS=85100 KiB (83.11 MiB). This is a new sample and need not equal the original screenshot's 197.20 MB. Categories are disjoint and cover the full RSS.

| Mapped region category | RSS KiB | PSS KiB |
| --- | ---: | ---: |
| Graphics drivers/compiler (LLVM, Mesa/Gallium, NVIDIA, EGL/GL, driver mappings) | 86304 | 23114 |
| GTK, fonts, other native libraries/files | 43244 | 22634 |
| WebKit and JavaScriptCore library mappings | 31300 | 15978 |
| Heap, anonymous mappings and stack | 13844 | 13844 |
| Shared buffers (GDK/Wayland, WebKit and other shared memory) | 8064 | 4126 |
| Application executable mappings | 5404 | 5404 |

Largest mappings: libLLVM.so.22.1=42104 KiB RSS, libwebkit2gtk=24624 KiB, libnvidia-gpucomp=22152 KiB, libnvidia-eglcore=9900 KiB, [heap]=7128 KiB, JavaScriptCore=6676 KiB, GTK=6572 KiB. Mapping names identify resident libraries and buffers, not individual allocation call stacks. Heap/anonymous memory contains allocations from Rust AND native dependencies; no attribution of all of it to application data is justified.

Shared_Clean=86264 KiB, Shared_Dirty=47836 KiB, Private_Clean=1924 KiB, Private_Dirty=52136 KiB. Thus private resident memory is about 52.8 MiB. RSS is resident physical mappings, not merely virtual address reservations; shared resident pages are counted in RSS of each process mapping them. This is why PSS is lower.

`readelf` confirms the GUI executable directly depends on GTK/GDK, WebKitGTK and JavaScriptCore. Gallium directly depends on LLVM and z3. Graphics libraries above are actually mapped into the GUI process on this machine; library presence alone does not establish which GPU performs rendering or whether software fallback is active.

AppImage execution: runtime mounts the package; AppRun sources the GTK hook and execs AppRun.wrapped; the wrapper starts usr/bin/chasing-plans with packaged libraries. The application creates the configured window/webview (Tauri Builder/run) before setup accesses it, then applies DocumentViewer and disables page cache. The frontend is served from packaged assets, not a Vite/Node server. The local dist JS+CSS is approximately 102 KB on disk (not a JS heap measurement). Rust's plan cache is empty in this fixture; filesystem polling returns an unchanged version without cloning/transmitting plans. The frontend's DOM/JS runs in the separate WebKitWebProcess and is not included in this main-process table.

Conclusion: the approximately 200 MB main-process RSS is dominated by resident native library/graphics mappings, not a 200 MB plan cache. This does not prove absence of all inefficient native allocations; exact allocation-site ownership of the remaining anonymous/private pages requires an allocation profiler. Current evidence does not justify attributing the main-process footprint to frontend source size, JSON caching or a lost DocumentViewer flag.
