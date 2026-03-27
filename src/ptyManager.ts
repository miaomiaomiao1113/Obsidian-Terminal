import * as cp from "child_process";
import * as path from "path";

/**
 * PtyManager - 通过子进程 (IPC) 封装 node-pty 的管理
 * 
 * 核心设计：
 * 1. 启动一个完全独立的 Node.js 子进程 (ptyHost.js)
 * 2. 避免 Electron 渲染进程中不准使用原生 worker_threads 的限制
 * 3. 将 IO 彻底与 UI 主线程解耦
 */
export class PtyManager {
	private childProc: cp.ChildProcess | null = null;
	private dataCallbacks: Array<(data: string) => void> = [];
	private exitCallbacks: Array<(exitCode: number) => void> = [];
	private pluginDir: string;
	private isReady = false;
	private writeQueue: string[] = []; // 防止后端未准备好时输入丢失

	constructor(pluginDir: string) {
		this.pluginDir = pluginDir;
	}

	/**
	 * 创建后台 PTY 子进程
	 */
	create(cols: number, rows: number, cwd: string): void {
		// 找到与 main.js 同级目录下的 ptyHost.js
		// 对于处于开发阶段，我们可能在 __dirname (src/)，但在构建后它们在同一目录
		let hostScript = path.join(this.pluginDir, "ptyHost.js");
		
		// 不再依赖 Obsidian 的 Electron 引擎（它阉割了后台运行能力）
		// 改用系统自带的 Node.js 作为纯洁的隔离容器
		this.childProc = cp.spawn("node", [hostScript], {
			env: {
				...process.env
			},
			stdio: ["pipe", "pipe", "pipe", "ipc"]
		});

		// 监听子进程的消息（IPC）
		this.childProc.on("message", (msg: any) => {
			if (msg.type === "ready") {
				this.isReady = true;
				// 将排队的按键输入发送出去
				while (this.writeQueue.length > 0) {
					const data = this.writeQueue.shift();
					if (data) this.sendToChild({ type: "write", data });
				}
			} else if (msg.type === "data") {
				// 收到终端标准输出内容，广播给前端 xterm
				for (const cb of this.dataCallbacks) {
					cb(msg.data);
				}
			} else if (msg.type === "exit") {
				for (const cb of this.exitCallbacks) {
					cb(msg.exitCode);
				}
			} else if (msg.type === "error") {
				for (const cb of this.dataCallbacks) {
					cb(`\x1b[31;1m[后台终端报错]:\x1b[0m ${msg.message}\r\n`);
				}
			}
		});

		// 错误处理
		this.childProc.on("error", (err) => {
			for (const cb of this.dataCallbacks) {
				cb(`\x1b[31;1m[子进程意外结束]:\x1b[0m ${err.message}\r\n`);
			}
		});

		// 发送初始化配置参数
		this.sendToChild({
			type: "init",
			options: {
				pluginDir: this.pluginDir,
				cols,
				rows,
				cwd
			}
		});
	}

	private sendToChild(msg: any) {
		if (this.childProc && this.childProc.connected && !this.childProc.killed) {
			this.childProc.send(msg);
		}
	}

	/**
	 * 向 PTY 写入数据（用户键盘输入）
	 */
	write(data: string): void {
		if (!this.isReady) {
			this.writeQueue.push(data);
		} else {
			this.sendToChild({ type: "write", data });
		}
	}

	/**
	 * 调整 PTY 窗口大小
	 */
	resize(cols: number, rows: number): void {
		this.sendToChild({ type: "resize", cols, rows });
	}

	/**
	 * 注册数据输出回调
	 */
	onData(callback: (data: string) => void): void {
		this.dataCallbacks.push(callback);
	}

	/**
	 * 注册进程退出回调
	 */
	onExit(callback: (exitCode: number) => void): void {
		this.exitCallbacks.push(callback);
	}

	/**
	 * 销毁 PTY 进程
	 */
	destroy(): void {
		if (this.childProc) {
			this.sendToChild({ type: "kill" });
			setTimeout(() => {
				if (this.childProc && !this.childProc.killed) {
					try {
						this.childProc.kill();
					} catch (e) {}
				}
				this.childProc = null;
			}, 100);
		}
		this.isReady = false;
		this.dataCallbacks = [];
		this.exitCallbacks = [];
	}
}
