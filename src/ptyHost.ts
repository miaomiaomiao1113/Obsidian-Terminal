import * as os from "os";
import * as path from "path";

type HostMessage =
	| { type: "data"; data: string }
	| { type: "error"; message: string }
	| { type: "exit"; exitCode: number }
	| { type: "ready"; pid: number };

interface InitOptions {
	pluginDir?: string;
	cols?: number;
	rows?: number;
	cwd?: string;
}

const EXIT_FLUSH_TIMEOUT_MS = 48;

let ptyProcess: any = null;
let pendingIpcMessages = 0;
let pendingExitCode: number | null = null;
let exitMessageSent = false;
let hardExitTimer: NodeJS.Timeout | null = null;

process.on("message", (message: any) => {
	if (message?.type === "init") {
		try {
			initPty(message.options as InitOptions);
		} catch (error) {
			sendMessage({
				type: "error",
				message: error instanceof Error ? error.message : String(error),
			});
		}
		return;
	}

	if (message?.type === "write") {
		ptyProcess?.write(message.data);
		return;
	}

	if (message?.type === "resize") {
		if (!ptyProcess) {
			return;
		}

		try {
			ptyProcess.resize(message.cols, message.rows);
		} catch {
			// Ignore resize races while the process is shutting down.
		}
		return;
	}

	if (message?.type === "kill") {
		quit();
	}
});

function initPty(options: InitOptions): void {
	const pty = loadNodePty(options.pluginDir ?? "");
	const shell = detectShell();
	const args = shell.includes("pwsh") || shell.includes("powershell") ? ["-NoLogo"] : [];

	ptyProcess = pty.spawn(shell, args, {
		name: "xterm-256color",
		cols: options.cols || 80,
		rows: options.rows || 24,
		cwd: options.cwd || os.homedir(),
		env: process.env,
		useConpty: true,
	});

	ptyProcess.onData((data: string) => {
		sendMessage({ type: "data", data });
	});

	ptyProcess.onExit((event: { exitCode: number }) => {
		requestExit(event.exitCode);
	});

	sendMessage({
		type: "ready",
		pid: ptyProcess.pid,
	});
}

function sendMessage(message: HostMessage, onSent?: () => void): void {
	if (!process.send) {
		onSent?.();
		return;
	}

	pendingIpcMessages++;
	process.send(message, (error) => {
		pendingIpcMessages = Math.max(0, pendingIpcMessages - 1);
		if (error) {
			console.error("Failed to send IPC message from ptyHost:", error);
		}
		onSent?.();
		maybeSendExit();
	});
}

function requestExit(exitCode: number): void {
	pendingExitCode = exitCode;
	if (!hardExitTimer) {
		hardExitTimer = setTimeout(() => {
			if (exitMessageSent) {
				return;
			}

			sendExitMessage(exitCode);
		}, EXIT_FLUSH_TIMEOUT_MS);
	}

	maybeSendExit();
}

function maybeSendExit(): void {
	if (pendingExitCode === null || exitMessageSent || pendingIpcMessages > 0) {
		return;
	}

	sendExitMessage(pendingExitCode);
}

function sendExitMessage(exitCode: number): void {
	exitMessageSent = true;
	pendingExitCode = null;

	if (hardExitTimer) {
		clearTimeout(hardExitTimer);
		hardExitTimer = null;
	}

	sendMessage({ type: "exit", exitCode }, () => {
		setTimeout(() => {
			quit();
		}, 16);
	});
}

function loadNodePty(pluginDir: string) {
	try {
		return require(path.join(pluginDir, "node_modules", "node-pty"));
	} catch (error) {
		console.error("Failed to load node-pty from plugin directory:", error);
	}

	try {
		return require("node-pty");
	} catch (error) {
		console.error("Failed to load node-pty directly:", error);
	}

	try {
		return require(path.join(__dirname, "..", "node_modules", "node-pty"));
	} catch (error) {
		console.error("Failed to load node-pty from development directory:", error);
	}

	throw new Error("Unable to load the node-pty native module on this machine.");
}

function detectShell(): string {
	if (process.platform === "win32") {
		try {
			const { execSync } = require("child_process");
			execSync("pwsh --version", { stdio: "ignore" });
			return "pwsh.exe";
		} catch {
			return "powershell.exe";
		}
	}

	if (process.platform === "darwin") {
		return "/bin/zsh";
	}

	return "/bin/bash";
}

function quit(): void {
	if (hardExitTimer) {
		clearTimeout(hardExitTimer);
		hardExitTimer = null;
	}

	if (ptyProcess) {
		try {
			ptyProcess.kill();
		} catch {
			// Ignore double-dispose races.
		}
		ptyProcess = null;
	}

	process.exit(0);
}

process.on("disconnect", () => {
	quit();
});

