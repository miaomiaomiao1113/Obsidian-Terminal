import { ItemView, Plugin, WorkspaceLeaf } from "obsidian";
import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { PtyManager } from "./ptyManager";
import { TerminalUnicodeWidthProvider } from "./terminalUnicode";

export const TERMINAL_VIEW_TYPE = "terminal-view";

type BufferType = "normal" | "alternate";
type DisposableLike = { dispose(): void };

interface TerminalSyncRequest {
	fit?: boolean;
	resetTextureAtlas?: boolean;
}

const TERMINAL_STATE_RECOVERY_SEQUENCE = "\x1b[?25h\x1b[?7h";
const FORCE_NORMAL_BUFFER_RECOVERY_SEQUENCE = "\x1b[?1049l\x1b[?25h\x1b[?7h";
const TERMINAL_THEME_BACKGROUND = "#232221";
const TERMINAL_FONT_FAMILY = [
	"'Cascadia Mono'",
	"'Sarasa Mono SC'",
	"'Noto Sans Mono CJK SC'",
	"'NSimSun'",
	"'Segoe UI Emoji'",
	"Consolas",
	"monospace",
].join(", ");

export class TerminalView extends ItemView {
	private terminal: Terminal | null = null;
	private fitAddon: FitAddon | null = null;
	private ptyManager: PtyManager | null = null;
	private resizeObserver: ResizeObserver | null = null;
	private intersectionObserver: IntersectionObserver | null = null;
	private readonly plugin: Plugin;
	private terminalContainer: HTMLElement | null = null;
	private terminalDisposables: DisposableLike[] = [];
	private ptyBindingDisposables: DisposableLike[] = [];
	private resizeTimer: number | null = null;
	private syncFrame: number | null = null;
	private renderWatchdogTimer: number | null = null;
	private awaitingRenderAfterWrite = false;
	private pendingSync: Required<TerminalSyncRequest> = {
		fit: false,
		resetTextureAtlas: false,
	};
	private lastBufferType: BufferType = "normal";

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

		this.terminalContainer = container.createDiv({ cls: "terminal-container" });
		this.initTerminal();
	}

	private initTerminal(): void {
		if (!this.terminalContainer) {
			return;
		}

		this.terminal = new Terminal({
			cursorBlink: true,
			cursorStyle: "block",
			fontSize: 14,
			fontFamily: TERMINAL_FONT_FAMILY,
			fontWeight: "400",
			fontWeightBold: "700",
			lineHeight: 1,
			letterSpacing: 0,
			scrollback: 10000,
			smoothScrollDuration: 0,
			drawBoldTextInBrightColors: true,
			allowProposedApi: true,
			allowTransparency: false,
			customGlyphs: true,
			windowsMode: process.platform === "win32",
			theme: {
				background: TERMINAL_THEME_BACKGROUND,
				foreground: "#cdd6f4",
				cursor: "#f5e0dc",
				cursorAccent: "#000000",
				selectionBackground: "#585b7066",
				selectionForeground: "#cdd6f4",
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

		this.fitAddon = new FitAddon();
		this.terminal.loadAddon(this.fitAddon);
		this.terminal.loadAddon(new WebLinksAddon());
		this.installUnicodeSupport();

		this.terminal.open(this.terminalContainer);
		this.configureTextInputSurface();
		this.bindTerminalEvents();
		this.setupObservers();

		window.requestAnimationFrame(() => {
			window.setTimeout(() => {
				if (!this.terminal) {
					return;
				}

				this.ensurePtyInitialized();
				this.queueTerminalSync({ fit: true, resetTextureAtlas: true });
			}, 50);
		});
	}

	private installUnicodeSupport(): void {
		if (!this.terminal) {
			return;
		}

		const unicode11Addon = new Unicode11Addon();
		this.terminal.loadAddon(unicode11Addon);

		const unicodeProvider = new TerminalUnicodeWidthProvider();
		this.terminal.unicode.register(unicodeProvider);
		this.terminal.unicode.activeVersion = unicodeProvider.version;
	}

	private configureTextInputSurface(): void {
		const textarea = this.terminal?.textarea;
		if (!textarea) {
			return;
		}

		textarea.spellcheck = false;
		textarea.setAttribute("autocapitalize", "off");
		textarea.setAttribute("autocomplete", "off");
		textarea.setAttribute("autocorrect", "off");

		this.registerDomEvent(textarea, "compositionstart", () => {
			this.syncTextInputOverlay();
		});

		this.registerDomEvent(textarea, "compositionupdate", () => {
			this.syncTextInputOverlay();
		});

		this.registerDomEvent(textarea, "compositionend", () => {
			window.setTimeout(() => this.syncTextInputOverlay(), 0);
		});

		this.syncTextInputOverlay();
	}

	private bindTerminalEvents(): void {
		if (!this.terminal || !this.terminalContainer) {
			return;
		}

		this.lastBufferType = this.terminal.buffer.active.type;

		this.registerDomEvent(this.terminalContainer, "keydown", (event) => {
			event.stopPropagation();
		});

		this.registerDomEvent(this.terminalContainer, "keyup", (event) => {
			event.stopPropagation();
		});

		this.terminal.attachCustomKeyEventHandler((event) => {
			if ((event.ctrlKey || event.metaKey) && event.code === "KeyC" && event.type === "keydown") {
				const selection = this.terminal?.getSelection();
				if (selection) {
					navigator.clipboard.writeText(selection).catch((error) => {
						console.error("Failed to copy terminal selection", error);
					});
					this.terminal?.clearSelection();
					return false;
				}
			}

			if ((event.ctrlKey || event.metaKey) && event.code === "KeyV" && event.type === "keydown") {
				return true;
			}

			if (event.shiftKey && event.code === "Insert" && event.type === "keydown") {
				return true;
			}

			return true;
		});

		this.registerDomEvent(this.terminalContainer, "mousedown", () => {
			this.terminal?.focus();
		});

		this.registerDomEvent(document, "visibilitychange", () => {
			if (!document.hidden) {
				this.ensurePtyInitialized();
				this.queueTerminalSync({ fit: true, resetTextureAtlas: true });
			}
		});

		this.registerDomEvent(window, "focus", () => {
			this.ensurePtyInitialized();
			this.queueTerminalSync({ fit: true, resetTextureAtlas: true });
		});

		this.registerEvent(this.app.workspace.on("layout-change", () => {
			this.ensurePtyInitialized();
			this.queueTerminalSync({ fit: true, resetTextureAtlas: true });
		}));

		this.terminalDisposables.push(
			this.terminal.onCursorMove(() => {
				this.syncTextInputOverlay();
			}),
			this.terminal.onRender(() => {
				this.awaitingRenderAfterWrite = false;
				this.syncTextInputOverlay();
			}),
			this.terminal.onWriteParsed(() => {
				this.awaitingRenderAfterWrite = true;
				this.armRenderWatchdog();
				this.syncTextInputOverlay();
			}),
			this.terminal.buffer.onBufferChange((buffer) => {
				const previousBufferType = this.lastBufferType;
				this.lastBufferType = buffer.type;

				if (previousBufferType === "alternate" && buffer.type === "normal") {
					this.recoverTerminalState(false);
					this.queueTerminalSync();
					this.syncTextInputOverlay();
					return;
				}

				this.queueTerminalSync();
				this.syncTextInputOverlay();
			}),
		);
	}

	private setupObservers(): void {
		if (!this.terminalContainer) {
			return;
		}

		if (!this.resizeObserver) {
			this.resizeObserver = new ResizeObserver(() => {
				if (this.resizeTimer !== null) {
					window.clearTimeout(this.resizeTimer);
				}

				this.resizeTimer = window.setTimeout(() => {
					this.resizeTimer = null;
					this.ensurePtyInitialized();
					this.queueTerminalSync({ fit: true, resetTextureAtlas: true });
				}, 100);
			});
			this.resizeObserver.observe(this.terminalContainer);
		}

		if (!this.intersectionObserver) {
			this.intersectionObserver = new IntersectionObserver((entries) => {
				if (entries.some((entry) => entry.isIntersecting)) {
					this.ensurePtyInitialized();
					this.queueTerminalSync({ fit: true, resetTextureAtlas: true });
				}
			}, { threshold: 0.01 });
			this.intersectionObserver.observe(this.terminalContainer);
		}
	}

	private ensurePtyInitialized(): void {
		if (!this.terminal || this.ptyManager || !this.isTerminalVisible()) {
			return;
		}

		this.flushTerminalSync({ fit: true, resetTextureAtlas: true });
		this.initPty();
		this.terminal.focus();
	}

	private syncTextInputOverlay(): void {
		// The IME dock position is fixed by CSS so xterm's internal textarea sync
		// cannot race with our own positioning and cause double-render flicker.
	}

	private recoverTerminalState(forceNormalBuffer: boolean): void {
		if (!this.terminal) {
			return;
		}

		const sequence = forceNormalBuffer || this.terminal.buffer.active.type === "alternate"
			? FORCE_NORMAL_BUFFER_RECOVERY_SEQUENCE
			: TERMINAL_STATE_RECOVERY_SEQUENCE;

		this.terminal.write(sequence);
	}

	private armRenderWatchdog(): void {
		if (this.renderWatchdogTimer !== null) {
			return;
		}

		this.renderWatchdogTimer = window.setTimeout(() => {
			this.renderWatchdogTimer = null;

			if (!this.awaitingRenderAfterWrite) {
				return;
			}

			this.awaitingRenderAfterWrite = false;
			this.queueTerminalSync({ resetTextureAtlas: true });
		}, 48);
	}

	private queueTerminalSync(request: TerminalSyncRequest = {}): void {
		this.pendingSync.fit = this.pendingSync.fit || !!request.fit;
		this.pendingSync.resetTextureAtlas = this.pendingSync.resetTextureAtlas || !!request.resetTextureAtlas;

		if (this.syncFrame !== null) {
			return;
		}

		this.syncFrame = window.requestAnimationFrame(() => {
			this.syncFrame = null;
			const nextRequest = { ...this.pendingSync };
			this.pendingSync.fit = false;
			this.pendingSync.resetTextureAtlas = false;
			this.flushTerminalSync(nextRequest);
		});
	}

	private flushTerminalSync(request: TerminalSyncRequest = {}): void {
		if (!this.terminal || !this.terminalContainer || !this.isTerminalVisible()) {
			return;
		}

		try {
			if (request.fit) {
				const previousCols = this.terminal.cols;
				const previousRows = this.terminal.rows;

				this.fitAddon?.fit();

				if (
					this.ptyManager &&
					(this.terminal.cols !== previousCols || this.terminal.rows !== previousRows)
				) {
					this.ptyManager.resize(this.terminal.cols, this.terminal.rows);
				}
			}

			if (request.resetTextureAtlas) {
				this.terminal.clearTextureAtlas();
			}

			this.terminal.refresh(0, Math.max(this.terminal.rows - 1, 0));
			this.syncTextInputOverlay();
		} catch {
			// Ignore sync errors while the view is being torn down.
		}
	}

	private isTerminalVisible(): boolean {
		if (!this.terminalContainer?.isConnected) {
			return false;
		}

		const rect = this.terminalContainer.getBoundingClientRect();
		return rect.width > 0 && rect.height > 0;
	}

	private initPty(): void {
		if (!this.terminal) {
			return;
		}

		try {
			const adapter = this.app.vault.adapter as { basePath?: string };
			const vaultPath = adapter.basePath ?? process.cwd();
			const pluginDir = (this.plugin.manifest as { dir?: string }).dir;
			const pluginBasePath = pluginDir
				? `${vaultPath}/.obsidian/plugins/${this.plugin.manifest.id}`
				: process.cwd();

			this.disposePtyBindings();

			this.ptyManager = new PtyManager(pluginBasePath);
			this.ptyManager.create(this.terminal.cols, this.terminal.rows, vaultPath);

			this.ptyBindingDisposables.push(
				this.terminal.onData((data: string) => {
					this.ptyManager?.write(data);
				}),
			);

			this.ptyManager.onData((data: string) => {
				this.terminal?.write(data);
			});

			this.ptyManager.onExit((exitCode: number) => {
				this.recoverTerminalState(true);
				this.terminal?.write(`\r\n\x1b[33m[进程已退出，代码: ${exitCode}]\x1b[0m\r\n`);
				this.terminal?.write("\x1b[36m按任意键重新启动终端...\x1b[0m");
				this.queueTerminalSync({ resetTextureAtlas: true });

				const restartDisposable = this.terminal?.onData(() => {
					restartDisposable?.dispose();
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
				`  2. 在插件目录运行 npx electron-rebuild -m . -o node-pty\r\n` +
				`  3. 检查 .node 文件是否存在于插件目录中\r\n`,
			);
		}
	}

	private restartTerminal(): void {
		this.recoverTerminalState(true);
		this.disposePtyBindings();
		this.ptyManager?.destroy();
		this.ptyManager = null;

		this.terminal?.reset();
		this.lastBufferType = this.terminal?.buffer.active.type ?? "normal";
		this.queueTerminalSync({ fit: true, resetTextureAtlas: true });
		this.ensurePtyInitialized();
	}

	private disposePtyBindings(): void {
		for (const disposable of this.ptyBindingDisposables) {
			disposable.dispose();
		}
		this.ptyBindingDisposables = [];
	}

	private disposeTerminalDisposables(): void {
		for (const disposable of this.terminalDisposables) {
			disposable.dispose();
		}
		this.terminalDisposables = [];
	}

	async onClose(): Promise<void> {
		if (this.resizeTimer !== null) {
			window.clearTimeout(this.resizeTimer);
			this.resizeTimer = null;
		}

		if (this.renderWatchdogTimer !== null) {
			window.clearTimeout(this.renderWatchdogTimer);
			this.renderWatchdogTimer = null;
		}

		if (this.syncFrame !== null) {
			window.cancelAnimationFrame(this.syncFrame);
			this.syncFrame = null;
		}

		this.resizeObserver?.disconnect();
		this.resizeObserver = null;

		this.intersectionObserver?.disconnect();
		this.intersectionObserver = null;

		this.disposePtyBindings();
		this.disposeTerminalDisposables();

		this.recoverTerminalState(true);
		this.ptyManager?.destroy();
		this.ptyManager = null;

		this.terminal?.reset();
		this.terminal?.dispose();
		this.terminal = null;
		this.fitAddon = null;
		this.terminalContainer = null;
		this.lastBufferType = "normal";
	}
}
