import { Plugin, WorkspaceLeaf } from "obsidian";
import { TerminalView, TERMINAL_VIEW_TYPE } from "./TerminalView";

export default class TerminalPlugin extends Plugin {
	async onload() {
		// 注册终端视图类型
		this.registerView(TERMINAL_VIEW_TYPE, (leaf: WorkspaceLeaf) => {
			return new TerminalView(leaf, this);
		});

		// 注册命令：打开终端
		this.addCommand({
			id: "open-terminal",
			name: "打开终端",
			callback: () => {
				this.activateTerminalView();
			},
		});

		// 在左侧 Ribbon 添加终端图标
		this.addRibbonIcon("terminal", "打开终端", () => {
			this.activateTerminalView();
		});

		console.log("Terminal Plugin loaded");
	}

	onunload() {
		// 关闭所有终端视图
		this.app.workspace.detachLeavesOfType(TERMINAL_VIEW_TYPE);
		console.log("Terminal Plugin unloaded");
	}

	/**
	 * 在右侧面板激活终端视图
	 */
	async activateTerminalView() {
		const { workspace } = this.app;

		// 检查是否已有终端视图打开
		let leaf = workspace.getLeavesOfType(TERMINAL_VIEW_TYPE)[0];

		if (!leaf) {
			// 在右侧面板创建新叶子
			const rightLeaf = workspace.getRightLeaf(false);
			if (rightLeaf) {
				leaf = rightLeaf;
				await leaf.setViewState({
					type: TERMINAL_VIEW_TYPE,
					active: true,
				});
			}
		}

		// 聚焦终端视图
		if (leaf) {
			workspace.revealLeaf(leaf);
		}
	}
}
