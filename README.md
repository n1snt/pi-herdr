# pi-herdr

Native [Herdr](https://herdr.dev) panels for [Pi](https://pi.dev), plus optional tools for running development services below the terminal that started them. Local terminals only. No daemon, server or API key.

- **Agents:** focus and pin agents, see blocked work, expand subagents and see elapsed times. With `pi-subagents`, the panel follows foreground and background work.
- **Status:** input/output tokens, cache reuse, tool calls and errors, compactions, configured MCP servers and Codex quota windows when available. Follows the focused terminal. No dependency on a personal harness.
- **Services:** start, observe, promote, restart and stop foreground jobs without changing tabs. Disabled by default.

## Install 1.5.1

Tested on macOS with Pi 1.12.0, Node 24, Herdr desktop 0.1.21 and hc 0.1.23. Open Herdr once first. Make sure `pi`, `herdr-app` and `hc` are on PATH. Services also need Python 3.9+ and a POSIX system.

```sh
git clone --branch v1.5.1 --depth 1 https://github.com/n1snt/pi-herdr.git
cd pi-herdr
pi install "$PWD"
node bin/setup.mjs check
node bin/setup.mjs install
```

Keep the checkout in place. Pi loads it directly. Setup links three mods and a new `pi-herdr` layout into `~/.config/herdr-app` (or `HERDR_APP_HOME`). It refuses to replace unrelated files. No postinstall scripts or changes to your selected layout. Run `/reload` in existing Pi terminals. Switch to the supplied layout with:

```sh
herdr-app do layout.switch --name pi-herdr
```

Or keep your layout and use these block contents in your own copy:

```json
{ "mod": "pi-herdr-agents", "props": { "part": "agents" } }
```
```json
{ "mod": "pi-herdr-status" }
```

`part: "spaces"` shows the workspace list. The panels inherit Herdr's theme. The supplied layout uses Herdr's built-in `tabs` and `workspace-chrome` assets.

## Native Pi subagent viewer

Run `node bin/setup.mjs install --native-tabs` (optionally add `--services`) and reload Pi. Requires the local Pi native installation under `~/.pi/agent/install` (tested on 1.12.0), Node, Python 3.9+, POSIX and pi-subagents 0.91.0. Set `PI_HERDR_TABS=0` to disable for a process.

A read-only terminal beside Pi uses Pi's own assistant and tool components and configured theme. Click tabs or press Left/Right or Tab/Shift+Tab. Scroll with the wheel, Up/Down or Page Up/Down; Ctrl+O expands/collapses tools. Completed tabs stay until you click × or press x. Press q to close the viewer. Closing it never stops a child. History lives in that viewer, not across reloads.

A custom Herdr pane header can take over the tab strip. For viewer panes (`pviewer` + owner ID), read `~/.cache/pi-herdr/header-<viewer-terminal>.json` for the session nonce, selected key and display items. Create the sibling `.json.action` file exclusively with `{session, action, key}`: use `attach` to hide the terminal strip, then `select` or `close` with an item key. The viewer consumes each request and validates the session. Without a header the in-terminal tabs remain. Test a configured header with `python3 tests/smoke_tabs.py --header` (briefly selects a disposable tab).

Native mode adds the session file path, cwd and owner identity to the private snapshot. The viewer reads the selected child's recent local session records (up to 2 MiB / 250 lines) directly. It displays assistant text, tool calls and results, which can contain sensitive data. It does not run tools, load custom extension renderers, or display system instructions or hidden reasoning. Until the child writes its session it uses the activity summary. The terminal may retain visible output.

## Lightweight subagent tabs

Run `node bin/setup.mjs install --tabs` (combine with `--services` if desired), then reload Pi. Requires Python 3.9+, POSIX and pi-subagents with fleet status (tested with 0.91.0). Set `PI_HERDR_TABS=0` to disable for a process.

The first active child opens a read-only pane on the right. Click a tab to follow its activity; switching preserves scroll position. Tabs disappear on completion. Closing the pane does not stop the children. Use short, descriptive task labels. The optional snapshot includes display labels and current activity from fleet status, never full tool arguments or transcripts. Completed tool names and counts come from foreground progress or the active background run's local status file. If unavailable, the panel uses the public snapshot counts. This is recent activity, not an exhaustive log.

## Optional service management

Run `node bin/setup.mjs install --services` and reload Pi. `PI_HERDR_SERVICES=1` or `0` overrides the setting for a process. The opt-in adds a Bash workflow guard: common long-running commands are redirected to the service tools. The guard identifies the job in a compound command. Keep setup and cleanup in Bash and pass only the foreground executable and its arguments to the service tool, never `bash -c`. This is a heuristic, not a sandbox. The tools require Bash and call it through Pi, preserving its permission checks. Running the CLI yourself is a normal shell command, not a Pi approval.

For a separate interactive Pi agent, use Bash directly, not a service pane:

```sh
herdr-app do tab.new --name 'Review' --folder "$PWD" --argv '["pi"]' --task 'Review the current diff. Do not edit.'
```

| Tool | What it does |
| --- | --- |
| `service_start` | Launch a known foreground command in a bottom pane. Verify readiness separately. |
| `service_run` | Run an uncertain job once. Return finite output, promote a sustained service or pause at a checkpoint. |
| `service_wait` | Keep observing the same terminal at a checkpoint. |
| `service_promote` | Show a confirmed persistent job without starting it again. |
| `service_list`, `service_logs` | Inspect state and recent output for this owner. |
| `service_stop`, `service_restart` | Interrupt and verify exit, or restart using the original arguments and directory. |

From a local Herdr terminal, try the CLI directly (or add this package's `bin/` to PATH):

```sh
bin/herdr-service start web -- npm run dev
bin/herdr-service list
bin/herdr-service logs web --lines 50
bin/herdr-service stop web
```

The owner is the terminal, not the Pi conversation. A 4:1 split keeps services in equal-width panes below the owner. Placement uses the versioned Herdr Core `herdr-app` document and retries conflicts. It refuses unknown mixed service rows. This depends on the document format; check compatibility before upgrading Herdr. Stop jobs before moving or uninstalling the package. A failed placement can leave a tracked job: check `list` and `stop NAME`.

Use foreground argv only. No detached processes. Jobs receive the requested working directory and executable search path, not arbitrary shell exports. Don't put secrets in command arguments. A TCP listener, watcher, readiness output or recognized silent worker can trigger promotion. Time alone doesn't. At a checkpoint inspect the job, then wait, promote or stop it; **do not start it again**. For ambiguous commands the optional project file `.pi/services.json` accepts exact argv lists, e.g. `{"finite":[["npm","run","integration"]],"persistent":[["make","watch-local"]]}`. Direct launch checks take precedence.

## Data and troubleshooting

Pi writes per-terminal snapshots under `~/.cache/pi-herdr/`. They contain counts, server and agent display names, state, timestamps and available quota metrics, not prompts, provider headers or transcripts. The panels ignore snapshots older than 15 seconds. Optional service bookkeeping is under `services/`; Herdr itself holds terminal history. Treat output as untrusted.

If status is empty, check that the focused pane runs interactive Pi and reload it. If upgrading from a custom bridge, disable its duplicate extensions first. For diagnostics run `node bin/setup.mjs check` and `herdr-app status`.

## Remove

Stop managed jobs, switch to your previous layout and remove references from any custom layouts. From this checkout:

```sh
node bin/setup.mjs uninstall
pi remove "$PWD"
```

Uninstall removes only links pointing to this installation. Reload Pi before deleting the checkout.

## Development

`npm test` runs Node's test runner and Python unittest. It uses the Pi SDK installed by Pi's native installer, or an SDK available to Node. `npm run check` validates temporary copies of the mods in Herdr. `npm pack` builds a dependency-free Pi package with host-provided peers. The scoped package name is `@n1snt/pi-herdr`; the unscoped npm package is unrelated.

MIT licensed.
