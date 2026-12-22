# WattEver

Control, graph and log a FNIRSI DPS-150 or DPS-150P power supply from your browser, desktop or phone.

**[Open the web app](https://anat01y.github.io/wattever/)**. No supply? It has a built-in simulator.

![WattEver showing live voltage, current and power](docs/screenshot.png)

Unofficial open-source software. Not affiliated with or endorsed by FNIRSI.

## Features
- **Control:** voltage, current, output, six presets, all protections, brightness and volume
- **Measure:** live graph with zoom and cursor, statistics, charge and energy, saved recordings, CSV and JSON export
- **Automate:** holds, ramps, sweeps and loops with stop conditions
- **Charge:** Li-ion, LiFePO4, lead-acid and NiMH, with checks before and limits during the charge
- **Command line:** status, setpoints, output and CSV logging

## Where it runs
| Platform | How it connects |
|---|---|
| Chrome, Edge, or Firefox 151+ on a computer | Web app, directly over USB |
| macOS, Windows, Linux | [Desktop app](https://github.com/Anat01y/wattever/releases), directly over USB |
| Android | App or Chrome, over a USB-C data adapter. Not yet tested on a real phone |
| iPhone, iPad | Remote control through the desktop app over Wi-Fi. Apple does not allow direct USB access |

Use the supply's **micro-USB** port for data. Its USB-C port only supplies power.

The Mac app is not notarized, so macOS warns the first time: open System Settings, Privacy & Security, and choose Open Anyway. On Linux, your user needs access to serial ports, usually through the `dialout` group.

## Safety
- The supply **keeps its output on** if the app closes, the computer sleeps or the cable is pulled. No app can switch it off then, so do not leave a risky load or a charging battery unattended.
- Clearing a protection trip and turning the output on are one command on this supply. WattEver asks first and never repeats it.
- WattEver refuses out-of-range values, because the supply itself accepts them.

## What has been tested
Tested on a DPS-150P (hardware V1.0, firmware V1.6) with **no load**, from the web app in Chrome, the macOS app and the command line: connection, settings, output voltage from 1 to 12 V, telemetry, automation and front-panel mode. The phone remote was tested in a browser on the same computer, not yet on an iPhone. The Android app was tested in an emulator without USB. The Windows and Linux apps are built automatically and have not been run with a supply. Current readings, constant-current mode, protection trips and battery charging have so far been tested **only in the simulator**. Reports from real loads are welcome.

## Development
```sh
npm install
npm test
npm run dev --workspace apps/ui                  # web app
npm run tauri --workspace apps/ui -- dev         # desktop app
npm start --workspace packages/cli -- status     # command line, or add --sim
```
Protocol, simulator, automation and charging logic are in `packages/core` and have no platform code. See [PLAN.md](PLAN.md) for the design.

The protocol comes from community reverse engineering, notably [cho45/fnirsi-dps-150](https://github.com/cho45/fnirsi-dps-150) and [mmgalushka/dps150](https://github.com/mmgalushka/dps150). WattEver is an independent implementation.

## Licence
[MIT](LICENSE)
