import type { IUnicodeVersionProvider } from "xterm";
import wcwidth from "wcwidth";

function toCodePointString(codePoint: number): string {
	try {
		return String.fromCodePoint(codePoint);
	} catch {
		return "";
	}
}

export class TerminalUnicodeWidthProvider implements IUnicodeVersionProvider {
	public readonly version = "obsidian-terminal-unicode";
	private readonly cache = new Map<number, 0 | 1 | 2>();

	public wcwidth(codePoint: number): 0 | 1 | 2 {
		const cached = this.cache.get(codePoint);
		if (cached !== undefined) {
			return cached;
		}

		const width = this.computeWidth(codePoint);
		if (this.cache.size > 4096) {
			this.cache.clear();
		}
		this.cache.set(codePoint, width);
		return width;
	}

	private computeWidth(codePoint: number): 0 | 1 | 2 {
		if (codePoint === 0) {
			return 0;
		}

		if (codePoint < 32 || (codePoint >= 0x7f && codePoint < 0xa0)) {
			return 0;
		}

		const char = toCodePointString(codePoint);
		if (!char) {
			return 1;
		}

		const width = wcwidth(char);
		if (width <= 0) {
			return 0;
		}

		return width >= 2 ? 2 : 1;
	}
}
