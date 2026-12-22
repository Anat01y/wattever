# WattEver

Control, graph and log a FNIRSI DPS-150 or DPS-150P power supply from your browser, desktop or phone.

**[Open the web app](https://anat01y.github.io/wattever/)**. No supply? It has a built-in simulator.

![WattEver showing live voltage, current and power](docs/screenshot.png)

Unofficial open-source software. Not affiliated with or endorsed by FNIRSI.

## Features
- **Control:** voltage, current, output, six presets, all protections, brightness and volume
- **Small currents:** readings switch to µA and mA by themselves. The DPS-150P measures microamps; the DPS-150 is only specified to about 5 mA
- **Measure:** live graph with zoom, two-cursor measuring, statistics, charge and energy, current-against-voltage plots, and recordings that survive a crash, with CSV and JSON export and import
- **Automate:** holds, ramps, sweeps and loops with stop conditions, saved and shared as files
- **Charge:** Li-ion, LiFePO4, lead-acid and NiMH, with checks before and limits during the charge. Lithium packs can go above 1C, up to 5C, after you confirm that the datasheet allows it
- **Protect:** safe limits for your project, alarms for trips and lost connections, and a bench view readable from across the room
- **Languages:** 31, including Arabic, Persian and Hebrew from right to left. It follows your device, or choose one in Settings
- **AI agents:** any agent that supports MCP can use the supply while you watch the live graph and can stop it. See below
- **Command line:** status, setpoints, output, protections, presets, programs and CSV logging

## Where it runs
| Platform | How it connects |
|---|---|
| Chrome, Edge, or Firefox 151+ on a computer | Web app, directly over USB. Works offline after the first visit |
| macOS, Windows, Linux | [Desktop app](https://github.com/Anat01y/wattever/releases), directly over USB |
| Android | App or Chrome, over a USB-C data adapter. Tested on an Android 11 phone |
| iPhone, iPad | Remote control through the desktop app over Wi-Fi. Each phone needs a code and your approval on the computer. Apple does not allow direct USB access, except through a custom driver on iPads with an M-series chip, which WattEver does not have |

Use the supply's **micro-USB** port for data. Its USB-C port only supplies power.

**The supply's own buttons and knob are locked while WattEver is connected.** The supply only sends readings about twice a second while its panel is locked. To keep the buttons and knob working, turn on "Keep the front panel usable while connected" in Settings; readings then arrive every 2 seconds.

The Mac app is not notarized, so macOS warns the first time: open System Settings, Privacy & Security, and choose Open Anyway. On Linux, your user needs access to serial ports, usually through the `dialout` group.

## Use it with an AI agent
Needs [Node.js](https://nodejs.org) 20 or newer. For Claude Code:
```sh
claude mcp add wattever -- npx -y https://github.com/Anat01y/wattever/releases/latest/download/wattever.tgz mcp
```
For other agents, add this to their MCP settings:
```json
{ "mcpServers": { "wattever": { "command": "npx", "args": ["-y", "https://github.com/Anat01y/wattever/releases/latest/download/wattever.tgz", "mcp"] } } }
```
Then ask, for example: *"Power my board with 3.3 V, at most 200 mA, and measure its sleep current."* The agent needs no other guide. To try it without a supply, add `--sim` after `mcp`.

**Watch and step in:** ask the agent for the monitor link. It opens WattEver in your browser with the live graph and a list of what the agent did. If you switch the output off there, the agent has to ask you before it can switch it on again.

**Limits for agents:** 5 V and 1 A, unless you add `--max-volts` and `--max-amps` after `mcp`. Set them to what your project can take. They also apply on the monitor page. They guard against mistakes, not against an agent that can run any command on your computer.

- The agent cannot switch on when something already puts voltage on the output, such as a battery, until you confirm it.
- When the agent's session ends, whatever it switched on goes off, unless you add `--keep-on`. If its process is killed or the computer sleeps, the output stays on.
- Only one program can hold the USB port. Press Disconnect in the web or desktop app first.
- An agent can ask to charge a battery, with the same profiles, checks and limits as the app. Charging starts only after you compare the plan with the battery's label and approve it on the monitor page. With the usual 5 V limit, only a single cell fits.
- To keep the page and the supply between sessions, run the same command with `serve` instead of `mcp` and leave it open. Agents without MCP can then use `call status`, `call set '{"volts":3.3}'` and so on.

## Safety
- Press **Esc** on any screen to turn the output off. If a dialog or a half-typed value is open, the first press closes that.
- **A battery on the output can damage the supply and its charger.** DPS-150 users report that when input power was lost, a connected battery fed back into the supply and its USB-C charger. FNIRSI recommends a Schottky diode at the output when charging batteries, for both models. Disconnect the battery before you unplug the supply. The app's Safety page has the details and sources.
- The supply **keeps its output on** if the app closes, the computer sleeps or the cable is pulled. No app can switch it off then, so do not leave a risky load or a charging battery unattended.
- Clearing a protection trip and turning the output on are one command on this supply. WattEver asks first and never repeats it.
- WattEver refuses out-of-range values, because the supply itself accepts them.
- The phone remote is not encrypted. Use it only on a network you trust.
- The web app shares its address (`anat01y.github.io`) with the author's other GitHub Pages, so they could use its stored data and USB permission. The desktop app does not have this limit.

## What has been tested
Tested on a DPS-150P (hardware V1.0, firmware V1.6) with no load, from the web app in Chrome, the macOS app and the command line: connection, settings, output voltage from 1 to 12 V, telemetry, automation and front-panel mode. The phone remote was tested over Wi-Fi with the macOS app, an Android phone (Android 11, Chrome) and an iPad (iPadOS 17, Safari), not yet on an iPhone. The Android app was tested on the same phone with the supply on its USB port, including pulling the cable with the output on. The Windows and Linux apps are built automatically and have not been run with a supply. With a real resistive load of about 1.7 Ω, current readings, constant-current mode, an overcurrent trip, recording and an automated sweep were tested up to **0.5 A**. Higher currents, other protection trips and battery charging have so far been tested **only in the simulator**. Reports from real loads are welcome.

## Development
```sh
npm install
npm test
npm run dev --workspace apps/ui                  # web app
npm run tauri --workspace apps/ui -- dev         # desktop app
npm start --workspace packages/cli -- status     # command line, or add --sim
npm run build --workspace packages/cli           # package for agents, after building the web app
```
Protocol, simulator, automation and charging logic are in `packages/core` and have no platform code. See [PLAN.md](PLAN.md) for the design.

Translations are in `apps/ui/src/locales`, one file per language, keyed by the English text. They were made with AI and not yet checked by native speakers, so corrections are welcome, above all to the safety texts. To add a language, add its file and list it in `apps/ui/src/i18n.ts`; the tests report anything missing.

The protocol comes from community reverse engineering, notably [cho45/fnirsi-dps-150](https://github.com/cho45/fnirsi-dps-150) and [mmgalushka/dps150](https://github.com/mmgalushka/dps150). WattEver is an independent implementation.

## Licence
[MIT](LICENSE)
