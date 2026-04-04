import * as cp from "child_process";
import * as path from "path";

type DataCallback = (data: string) => void;
type ExitCallback = (exitCode: number) => void;

export class PtyManager {
	private childProc: cp.ChildProcess | null = null;
	private dataCallbacks: DataCallback[] = [];
	private exitCallbacks: ExitCallback[] = [];
	private readonly pluginDir: string;
	private isReady = false;
	private writeQueue: string[] = [];

	constructor(pluginDir: string) {
		this.pluginDir = pluginDir;
	}

	create(cols: number, rows: number, cwd: string): void {
		const hostScript = path.join(this.pluginDir, "ptyHost.js");

		this.childProc = cp.spawn("node", [hostScript], {
			env: {
				...process.env,
			},
			stdio: ["pipe", "ignore", "ignore", "ipc"],
			windowsHide: true,
		});

		this.childProc.on("message", (message: any) => {
			if (message.type === "ready") {
				this.isReady = true;
				while (this.writeQueue.length > 0) {
					const data = this.writeQueue.shift();
					if (data) {
						this.sendToChild({ type: "write", data });
					}
				}
				return;
			}

			if (message.type === "data") {
				for (const callback of this.dataCallbacks) {
					callback(message.data);
				}
				return;
			}

			if (message.type === "exit") {
				for (const callback of this.exitCallbacks) {
					callback(message.exitCode);
				}
				return;
			}

			if (message.type === "error") {
				for (const callback of this.dataCallbacks) {
					callback(`\x1b[31;1m[后台终端错误]:\x1b[0m ${message.message}\r\n`);
				}
			}
		});

		this.childProc.on("error", (error) => {
			for (const callback of this.dataCallbacks) {
				callback(`\x1b[31;1m[子进程异常结束]:\x1b[0m ${error.message}\r\n`);
			}
		});

		this.childProc.on("exit", () => {
			this.isReady = false;
			this.childProc = null;
		});

		this.sendToChild({
			type: "init",
			options: {
				pluginDir: this.pluginDir,
				cols,
				rows,
				cwd,
			},
		});
	}

	write(data: string): void {
		if (!this.isReady) {
			this.writeQueue.push(data);
			return;
		}

		this.sendToChild({ type: "write", data });
	}

	resize(cols: number, rows: number): void {
		this.sendToChild({ type: "resize", cols, rows });
	}

	onData(callback: DataCallback): void {
		this.dataCallbacks.push(callback);
	}

	onExit(callback: ExitCallback): void {
		this.exitCallbacks.push(callback);
	}

	destroy(): void {
		if (this.childProc) {
			this.sendToChild({ type: "kill" });
			setTimeout(() => {
				if (this.childProc && !this.childProc.killed) {
					try {
						this.childProc.kill();
					} catch {
						// Ignore races while shutting down the host process.
					}
				}
				this.childProc = null;
			}, 100);
		}

		this.isReady = false;
		this.dataCallbacks = [];
		this.exitCallbacks = [];
		this.writeQueue = [];
	}

	private sendToChild(message: any): void {
		if (this.childProc && this.childProc.connected && !this.childProc.killed) {
			this.childProc.send(message);
		}
	}
}

