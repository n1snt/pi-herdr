# pi-herdr

Native [Herdr](https://herdr.dev) panels for [Pi](https://pi.dev), plus optional tools for running development services below the terminal that started them. Local terminals only. No daemon, server or API key.

- **Agents:** focus and pin agents, see blocked work, expand subagents and see elapsed times. With `pi-subagents`, the panel follows foreground and background work.
- **Status:** input/output tokens, cache reuse, tool calls and errors, compactions, configured MCP servers and Codex quota windows when available. Follows the focused terminal. No dependency on a personal harness.
- **Permissions:** an optional `@gotgenes/pi-permission-system` prompt lights up the status panel. Review and answer in Pi. The mod cannot grant permission, set rules or submit terminal input.
- **Services:** start, observe, promote, restart and stop foreground jobs without changing tabs. Disabled by default.

## Install 1.1.0

Tested on macOS with Pi 1.12.0, Node 24, Herdr desktop 0.1.21 and hc 0.1.23. Open Herdr once first. Make sure `pi`, `herdr-app` and `hc` are on PATH. Services also need Python 3.9+ and a POSIX system.

```sh
git clone --branch v1.1.0 --depth 1 https://github.com/n1snt/pi-herdr.git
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

## Optional native permissions

The standard permission package still works unchanged. To replace its decision display you need the opt-in [companion presenter proposal](https://github.com/gotgenes/pi-packages/pull/1243), not the unmodified 58.1.1 entry. This feature requires Python 3 and a local Unix socket. Do not load two permission extensions.

For an operator-owned wrapper where the fork is installed as a dependency, use the following instead of the default permission entry:

```ts
import { withPromptPresenter } from "@gotgenes/pi-permission-system/presenter";
import { herdrPresenter } from "@n1snt/pi-herdr/src/presenter.ts";
export default withPromptPresenter(herdrPresenter);
```

The supplied layout has a floating controller and a hidden 164px block beneath the terminal column. For a custom layout copy both `pi-prompt-sync` and `pi-prompt` from `layouts/pi-herdr.json`. Only the current space, tab, pane and terminal can display a request. Switching away hides the panel without denying the request. Ctrl+O returns to Pi for full details. Pi handles hotkeys, editing, save review, timeouts and final confirmation. Clicking selects only. On a mouse-selected grant, Enter first opens full review in Pi. No IPC message grants a request.

During a prompt, a private directory under `~/.cache/pi-herdr/prompts` holds a transient ID, timestamp and Unix socket. The bounded display text crosses the socket, not files or shell arguments. Local processes running as your user are within the display trust boundary; this is not a sandbox. If acknowledgement stops, the inline dialog returns automatically. Set `PI_HERDR_PROMPTS=0` to keep the original display.

## Optional service management

Run `node bin/setup.mjs install --services` and reload Pi. `PI_HERDR_SERVICES=1` or `0` overrides the setting for a process. The opt-in adds a Bash workflow guard: common long-running commands are redirected to the service tools. The guard identifies the job in a compound command. Keep setup and cleanup in Bash and pass only the foreground executable and its arguments to the service tool, never `bash -c`. This is a heuristic, not a sandbox. The tools require Bash and call it through Pi, preserving its permission checks. Running the CLI yourself is a normal shell command, not a Pi approval.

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

Pi writes per-terminal snapshots under `~/.cache/pi-herdr/`. They contain counts, server and agent display names, state, timestamps and available quota metrics, not prompts, provider headers or transcripts. The panels ignore snapshots older than 15 seconds. Optional service bookkeeping is under `services/`; Herdr itself holds terminal history. Treat output as untrusted. No approval is accepted from these files.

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
