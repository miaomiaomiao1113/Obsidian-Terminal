/**
 * postbuild.mjs
 * 构建后脚本：将 node-pty 的完整运行时文件复制到插件输出目录
 * 保留 node-pty 原始目录结构，确保运行时 require 可以正确加载
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outputDir = __dirname; // main.js 所在目录
const nodePtySrc = path.join(__dirname, "node_modules", "node-pty");

let copied = 0;

/**
 * 递归复制目录
 */
function copyDirSync(src, dest) {
	if (!fs.existsSync(src)) return;
	if (!fs.existsSync(dest)) fs.mkdirSync(dest, { recursive: true });

	for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
		const srcPath = path.join(src, entry.name);
		const destPath = path.join(dest, entry.name);

		if (entry.isDirectory()) {
			copyDirSync(srcPath, destPath);
		} else {
			// 跳过 .pdb 调试文件（太大）和测试文件
			if (entry.name.endsWith(".pdb") || entry.name.endsWith(".test.js") || entry.name.endsWith(".test.js.map")) {
				continue;
			}
			fs.copyFileSync(srcPath, destPath);
			copied++;
		}
	}
}

// 创建目标 node-pty 目录
const destNodePty = path.join(outputDir, "node_modules", "node-pty");

console.log("正在复制 node-pty 运行时文件...");

// 1. 复制 lib/ 目录（node-pty 的 JS 绑定代码）
copyDirSync(
	path.join(nodePtySrc, "lib"),
	path.join(destNodePty, "lib")
);
console.log("  ✓ lib/ 目录");

// 2. 复制 prebuilds/ 目录（预编译的 .node 原生模块）
copyDirSync(
	path.join(nodePtySrc, "prebuilds"),
	path.join(destNodePty, "prebuilds")
);
console.log("  ✓ prebuilds/ 目录");

// 3. 复制 build/Release/ 目录（如果存在编译产物）
if (fs.existsSync(path.join(nodePtySrc, "build", "Release"))) {
	copyDirSync(
		path.join(nodePtySrc, "build", "Release"),
		path.join(destNodePty, "build", "Release")
	);
	console.log("  ✓ build/Release/ 目录");
}

// 4. 复制 package.json（require 解析需要）
const pkgJsonSrc = path.join(nodePtySrc, "package.json");
if (fs.existsSync(pkgJsonSrc)) {
	fs.mkdirSync(destNodePty, { recursive: true });
	fs.copyFileSync(pkgJsonSrc, path.join(destNodePty, "package.json"));
	copied++;
	console.log("  ✓ package.json");
}

// 清理旧的 node-pty-lib（上一版 postbuild 的产物）
const oldPtyLib = path.join(outputDir, "node-pty-lib");
if (fs.existsSync(oldPtyLib)) {
	fs.rmSync(oldPtyLib, { recursive: true, force: true });
	console.log("  ✓ 清理旧的 node-pty-lib 目录");
}

console.log(`\n✓ 共复制 ${copied} 个文件到插件目录`);
console.log(`  目标: ${destNodePty}`);

// == 自动部署到 Obsidian 插件目录 ==
const obsidianPluginDir = path.join(
	process.env.USERPROFILE || process.env.HOME || "",
	"Documents", "Obsidian Vault One", ".obsidian", "plugins", "obsidian-terminal"
);

if (fs.existsSync(obsidianPluginDir)) {
	const filesToDeploy = ["main.js", "ptyHost.js", "styles.css", "manifest.json"];
	console.log("\n正在部署到 Obsidian 插件目录...");
	for (const file of filesToDeploy) {
		const src = path.join(outputDir, file);
		const dest = path.join(obsidianPluginDir, file);
		if (fs.existsSync(src)) {
			fs.copyFileSync(src, dest);
			console.log(`  ✓ ${file}`);
		}
	}
	// 同步 node_modules/node-pty 到插件目录
	try {
		const pluginNodePty = path.join(obsidianPluginDir, "node_modules", "node-pty");
		copyDirSync(destNodePty, pluginNodePty);
		console.log(`  ✓ node_modules/node-pty`);
	} catch (e) {
		console.log(`  ⚠ 跳过 node_modules/node-pty (可能正被 Obsidian 占用)`);
	}
	console.log(`✓ 部署完成: ${obsidianPluginDir}`);
} else {
	console.log(`\n⚠ 未找到 Obsidian 插件目录，跳过自动部署: ${obsidianPluginDir}`);
}
