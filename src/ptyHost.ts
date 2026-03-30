import * as path from "path";
import * as os from "os";

// 这是一个独立的 Node.js 进程文件，专门用来运行 node-pty
// 通过 IPC 与主进程通信，避免 Electron renderer 的限制

let ptyProcess: any = null;

// 从宿主插件发送过来的初始化消息
process.on("message", (msg: any) => {
	if (msg.type === "init") {
		try {
			initPty(msg.options);
		} catch (error) {
			process.send?.({ type: "error", message: error instanceof Error ? error.message : String(error) });
		}
	} else if (msg.type === "write") {
		if (ptyProcess) {
			ptyProcess.write(msg.data);
		}
	} else if (msg.type === "resize") {
		if (ptyProcess) {
			try {
				ptyProcess.resize(msg.cols, msg.rows);
			} catch (e) {
				// 忽略 resize 时的偶尔错误
			}
		}
	} else if (msg.type === "kill") {
		quit();
	}
});

function initPty(options: any) {
	const { pluginDir, cols, rows, cwd } = options;

	const pty = loadNodePty(pluginDir);
	const shell = detectShell();
	
	// 如果是 PowerShell，则传入 -NoLogo 参数以隐藏顶部的版权和版本提示信息
	const args = shell.includes("pwsh") || shell.includes("powershell") ? ["-NoLogo"] : [];

	ptyProcess = pty.spawn(shell, args, {
		name: "xterm-256color",
		cols: cols || 80,
		rows: rows || 24,
		cwd: cwd || os.homedir(),
		env: process.env,
		useConpty: true, // Windows 10+ 推荐的后端，底层会用到 worker_threads
	});

	// 将终端的输出转发给父进程
	ptyProcess.onData((data: string) => {
		process.send?.({ type: "data", data });
	});

	// 终端进程结束
	ptyProcess.onExit((e: { exitCode: number }) => {
		process.send?.({ type: "exit", exitCode: e.exitCode });
		quit();
	});

	// 通知主进程已成功启动
	process.send?.({ type: "ready", pid: ptyProcess.pid });
}

function loadNodePty(pluginDir: string) {
	// 策略 1: 尝试从插件目录的 node_modules 加载
	try {
		return require(path.join(pluginDir, "node_modules", "node-pty"));
	} catch (e) {
		console.error("加载插件目录 node-pty 失败:", e);
	}

	// 策略 2: 直接 require
	try {
		return require("node-pty");
	} catch (e) {
		console.error("直接加载 node-pty 失败:", e);
	}

	// 策略 3: fallback 开发目录
	try {
		return require(path.join(__dirname, "..", "node_modules", "node-pty"));
	} catch (e) {
		console.error("加载开发目录 node-pty 失败:", e);
	}

	throw new Error(`无法在这台电脑加载 node-pty 原生模块。请确保 .node 二进制文件已就绪。`);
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
	} else if (process.platform === "darwin") {
		return "/bin/zsh";
	} else {
		return "/bin/bash";
	}
}

function quit() {
	if (ptyProcess) {
		try {
			ptyProcess.kill();
		} catch (e) {}
		ptyProcess = null;
	}
	process.exit(0);
}

// 如果父进程意外断开，自动退出
process.on("disconnect", () => {
	quit();
});
