import { ItemView, WorkspaceLeaf, Plugin } from "obsidian";
import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { PtyManager } from "./ptyManager";

export const TERMINAL_VIEW_TYPE = "terminal-view";

export class TerminalView extends ItemView {
	private terminal: Terminal | null = null;
	private fitAddon: FitAddon | null = null;
	private ptyManager: PtyManager | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private plugin: Plugin;
	private terminalContainer: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: Plugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return TERMINAL_VIEW_TYPE;
	}

	getDisplayText(): string {
		return "终端";
	}

	getIcon(): string {
		return "terminal";
	}

	async onOpen(): Promise<void> {
		const container = this.containerEl.children[1] as HTMLElement;
		container.empty();
		container.addClass("terminal-view-container");


		// 创建终端容器
		this.terminalContainer = container.createDiv({ cls: "terminal-container" });

		// 初始化 xterm.js
		this.initTerminal();
	}

	// 样式已通过 build 集中到 styles.css 中

	private initTerminal(): void {
		if (!this.terminalContainer) return;

		// 创建 xterm.js 终端实例
		this.terminal = new Terminal({
			cursorBlink: true,
			cursorStyle: "bar",
			fontSize: 14,
			fontFamily: "'Cascadia Code', 'Fira Code', 'JetBrains Mono', 'Consolas', monospace",
			lineHeight: 1.2,
			letterSpacing: 0,
			scrollback: 5000,
			allowProposedApi: true,
			allowTransparency: true,
			theme: {
				background: "transparent",
				foreground: "#cdd6f4",
				cursor: "#f5e0dc",
				cursorAccent: "#000000",
				selectionBackground: "#585b7066",
				selectionForeground: "#cdd6f4",
				// Catppuccin Mocha 配色
				black: "#45475a",
				red: "#f38ba8",
				green: "#a6e3a1",
				yellow: "#f9e2af",
				blue: "#89b4fa",
				magenta: "#f5c2e7",
				cyan: "#94e2d5",
				white: "#bac2de",
				brightBlack: "#585b70",
				brightRed: "#f38ba8",
				brightGreen: "#a6e3a1",
				brightYellow: "#f9e2af",
				brightBlue: "#89b4fa",
				brightMagenta: "#f5c2e7",
				brightCyan: "#94e2d5",
				brightWhite: "#a6adc8",
			},
		});

		// 加载插件
		this.fitAddon = new FitAddon();
		this.terminal.loadAddon(this.fitAddon);
		this.terminal.loadAddon(new WebLinksAddon());

		// 挂载到 DOM
		this.terminal.open(this.terminalContainer);

		// == 关键修复 == 
		// 防止 Obsidian 的全局快捷键系统吃掉终端的按键（阻止冒泡，但绝不能阻止向下传递）
		this.terminalContainer.addEventListener("keydown", (e) => {
			e.stopPropagation();
		});
		this.terminalContainer.addEventListener("keyup", (e) => {
			e.stopPropagation();
		});

		// [新增] 接管终端内的复制粘贴快捷键
		this.terminal.attachCustomKeyEventHandler((arg) => {
			// 处理 Ctrl+C / Cmd+C
			if ((arg.ctrlKey || arg.metaKey) && arg.code === "KeyC" && arg.type === "keydown") {
				const selection = this.terminal?.getSelection();
				if (selection) {
					navigator.clipboard.writeText(selection);
					this.terminal?.clearSelection();
					return false; // 阻止将按键传给 PTY（即阻挡 x03 的产生）
				}
			}
			// 处理 Ctrl+V / Cmd+V (粘贴)
			if ((arg.ctrlKey || arg.metaKey) && arg.code === "KeyV" && arg.type === "keydown") {
				navigator.clipboard.readText().then(text => {
					this.ptyManager?.write(text);
				}).catch(err => console.error("读取剪贴板失败:", err));
				return false; // 阻止默认按键流程
			}
			return true;
		});

		// [新增] 支持右键行为（类似 Windows Terminal 和 Putty：有选中则复制，无选中则粘贴）
		this.terminalContainer.addEventListener("contextmenu", (e) => {
			e.preventDefault();
			const selection = this.terminal?.getSelection();
			if (selection) {
				navigator.clipboard.writeText(selection);
				this.terminal?.clearSelection();
			} else {
				navigator.clipboard.readText().then(text => {
					this.ptyManager?.write(text);
				}).catch(err => console.error("读取剪贴板失败:", err));
			}
		});

		// 点击终端区域时自动聚焦到 xterm textarea
		this.terminalContainer.addEventListener("mousedown", () => {
			this.terminal?.focus();
		});

		// 适应容器大小
		setTimeout(() => {
			this.fitAddon?.fit();
		}, 100);

		// 初始化 PTY
		this.initPty();

		// 监听容器大小变化（加入防抖机制，防止大量 resize 导致 conpty 重复吐出缓冲导致画面不停堆叠）
		let resizeTimeout: any = null;
		this.resizeObserver = new ResizeObserver(() => {
			if (resizeTimeout) clearTimeout(resizeTimeout);
			resizeTimeout = setTimeout(() => {
				this.handleResize();
			}, 150); // 150ms 已经足够过滤掉窗口动画的连续触发
		});
		this.resizeObserver.observe(this.terminalContainer);

		// 强制获取焦点
		setTimeout(() => {
			this.terminal?.focus();
		}, 300);
	}

	private initPty(): void {
		if (!this.terminal) return;

		try {
			// 获取 Vault 路径作为工作目录
			const adapter = this.app.vault.adapter as any;
			const vaultPath = adapter.basePath || process.cwd();

			// 获取插件目录路径
			const pluginDir = (this.plugin.manifest as any).dir;
			const pluginBasePath = pluginDir
				? `${vaultPath}/.obsidian/plugins/${this.plugin.manifest.id}`
				: process.cwd();

			const cols = this.terminal.cols;
			const rows = this.terminal.rows;

			this.ptyManager = new PtyManager(pluginBasePath);
			this.ptyManager.create(cols, rows, vaultPath);

			// 绑定 I/O: 用户输入 → PTY
			this.terminal.onData((data: string) => {
				this.ptyManager?.write(data);
			});

			// 绑定 I/O: PTY 输出 → xterm
			this.ptyManager.onData((data: string) => {
				this.terminal?.write(data);
			});

			// PTY 退出时显示提示
			this.ptyManager.onExit((exitCode: number) => {
				this.terminal?.write(`\r\n\x1b[33m[进程已退出，代码: ${exitCode}]\x1b[0m\r\n`);
				this.terminal?.write("\x1b[36m按任意键重启终端...\x1b[0m");
				
				// 按任意键重启
				const disposable = this.terminal?.onData(() => {
					disposable?.dispose();
					this.restartTerminal();
				});
			});
		} catch (error) {
			console.error("Failed to initialize PTY:", error);
			this.terminal.write(
				`\r\n\x1b[31m错误: 无法启动终端\x1b[0m\r\n` +
				`\x1b[33m${error instanceof Error ? error.message : String(error)}\x1b[0m\r\n\r\n` +
				`\x1b[36m可能的解决方案:\x1b[0m\r\n` +
				`  1. 确保 node-pty 原生模块已正确编译\r\n` +
				`  2. 在插件目录运行: npx electron-rebuild -m . -o node-pty\r\n` +
				`  3. 检查 .node 文件是否存在于插件目录中\r\n`
			);
		}
	}

	private handleResize(): void {
		if (!this.fitAddon || !this.terminal) return;

		try {
			this.fitAddon.fit();
			const cols = this.terminal.cols;
			const rows = this.terminal.rows;
			this.ptyManager?.resize(cols, rows);
		} catch (e) {
			// 忽略 resize 错误（视图可能正在关闭）
		}
	}

	private restartTerminal(): void {
		// 销毁旧的 PTY
		this.ptyManager?.destroy();
		this.ptyManager = null;

		// 清屏并重新初始化
		this.terminal?.clear();
		this.terminal?.reset();
		this.initPty();
	}

	async onClose(): Promise<void> {
		// 清理资源
		this.resizeObserver?.disconnect();
		this.resizeObserver = null;

		this.ptyManager?.destroy();
		this.ptyManager = null;

		this.terminal?.dispose();
		this.terminal = null;
		this.fitAddon = null;
	}
}
