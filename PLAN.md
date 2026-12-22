# WattEver: project plan

Unofficial control app for the FNIRSI DPS-150 and DPS-150P. MIT licence. Not affiliated with FNIRSI.

## Decisions
| Topic | Decision |
|---|---|
| UI | One TypeScript + React interface for every platform |
| Web | Static site on GitHub Pages: Web Serial on desktop, WebUSB on Android Chrome |
| Desktop, Android | Tauri 2 shell around the same UI |
| iPhone, iPad | Remote control served by the desktop app over Wi-Fi; off by default, pairing code required |
| Out of scope for v1 | Cloud accounts, AI features, other supply models, firmware updates |

## v1 features
- Control: V/I, output, six presets, all protections, brightness, volume
- Measure: live graphs with zoom and cursors, statistics, Ah/Wh, session history, CSV/JSON export
- Automate: steps, ramps, sweeps, loops, stop conditions
- Battery: Li-ion, LiFePO4, lead-acid and NiMH profiles with cutoffs
- Simulator, keyboard shortcuts, dark/light themes, command-line tool

## Safety rules
1. Connecting never changes the output.
2. Disconnecting or quitting with the output on asks whether to turn it off.
3. A failed automation or charge turns the output off.
4. Switching on after a protection trip needs explicit acknowledgement: the same command clears the trip and enables the output. It is never retried automatically.
5. The host enforces limits, because the supply stores out-of-range values.
6. Command `0xC0` (firmware-update mode) cannot be encoded.
7. The app cannot act after a crash or a pulled cable. It says so before unattended runs.

## Architecture
- `packages/core`: protocol, device session, simulator, automation, battery logic. No UI or platform code.
- `packages/cli`: command-line tool and MCP server. One process holds the USB port and serves agents, the command line and the monitor page.
- `apps/ui`: React interface and browser transports.
- `apps/ui/src-tauri`: native shell, serial access, Wi-Fi remote.

All platforms implement one `Transport` interface (open, write, close, incoming bytes). The simulator implements it at byte level.

## Milestones
1. Protocol, device session and simulator
2. Web app
3. Desktop app
4. Automation and battery charging
5. iPhone remote
6. Android
7. Release: CI, GitHub Pages, builds

## Open risks
- The protocol is reverse-engineered; firmware coverage is thin. Development hardware is a DPS-150P, HW V1.0, FW V1.6.
- Current, CC mode and charging need a real load. Until then they are verified in the simulator only.
- Android needs testing on a real phone.
- macOS builds are not notarized without a Developer ID certificate.
