# Changelog

## 1.5.1

Open the subagent pane at 28.5% of the owning split. Existing panes keep their width.

## 1.5.0

Allow a native Herdr pane header to replace terminal-drawn tabs. Render the task label with Pi’s user-message component below the header. Other layouts retain their terminal controls.

## 1.4.1

Style the native viewer like Herdr's Brutalist tab bar with numbered labels, an inverted active tab, theme-colored status badges and a close button on the selected finished tab.

## 1.4.0

Add an opt-in read-only Pi terminal viewer with native tool and assistant rendering, clickable tabs, scrollback, Ctrl+O expansion, and manual dismissal of completed tabs.

## 1.3.1

Show recently completed tools and counts even when no call is active at poll time. Keep arguments and tool output out of panel snapshots.

## 1.3.0

Add opt-in live subagent tabs beside the owning Pi terminal. Keep the service row below both panes and remove the inspector when the fleet empties.

## 1.2.2

Allow explicit Pi agent tabs through the Bash guard with either flags or a JSON payload. Keep service launches guarded and stop checking long prompts as script filenames.

## 1.2.1

Keep one-shot commands such as `pnpm --dir apps/worker exec vitest run` in Bash. Inspect the command after `exec` for servers and custom scripts instead of interpreting its `run` argument as a package script.

## 1.2.0

Removed the permission presenter, display and status tracking. Pi handles permissions directly. If upgrading from 1.1.0, uninstall its links first and restore the stock permission extension instead of a custom wrapper.

## 1.1.0

Optional native permission panel for the focused local terminal, using the proposed permission-system presenter. Grants stay under Pi keyboard control; stock installations retain their existing behavior.

## 1.0.2

Keep Pi/Herdr installation and checks in Bash. For compound commands, identify the foreground job to run separately and explain how to avoid inline shell wrappers.

## 1.0.1

The packaged service manager now recognizes terminals started by the previous Stow installation. All other ownership and pane checks still apply.

## 1.0.0

First release: local agent and subagent panels, session activity, Codex limits, permission indicators and opt-in foreground service management.
