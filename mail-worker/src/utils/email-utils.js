const emailUtils = {

	getDomain(email) {
		if (typeof email !== 'string') return '';
		const parts = email.split('@');
		return parts.length === 2 ? parts[1] : '';
	},

	getName(email) {
		if (typeof email !== 'string') return '';
		const parts = email.trim().split('@');
		return parts.length === 2 ? parts[0] : '';
	},

	formatText(text) {
		if (!text) return ''
		return text
			.split('\n')
			.map(line => {
				return line.replace(/[\u200B-\u200F\uFEFF\u034F\u200B-\u200F\u00A0\u3000\u00AD]/g, '')
					.replace(/\s+/g, ' ')
					.trim();
			})
			.join('\n')
			.replace(/\n{3,}/g, '\n')
			.trim();
	},

	htmlToText(content) {
		if (!content) return ''
		try {
			const text = String(content)
				.replace(/<!--[\s\S]*?-->/g, ' ')
				.replace(/<(?:script|style|title|head|noscript)\b[^>]*>[\s\S]*?<\/(?:script|style|title|head|noscript)>/gi, ' ')
				.replace(/<(?:br|hr)\b[^>]*\/?>/gi, '\n')
				.replace(/<\/(?:p|div|li|tr|h[1-6]|blockquote|section|article|header|footer|table)>/gi, '\n')
				.replace(/<[^>]+>/g, ' ')
				.replace(/&nbsp;/gi, ' ')
				.replace(/&amp;/gi, '&')
				.replace(/&lt;/gi, '<')
				.replace(/&gt;/gi, '>')
				.replace(/&quot;/gi, '"')
				.replace(/&#39;|&apos;/gi, "'")
				.replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
					const cp = parseInt(hex, 16);
					return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
				})
				.replace(/&#(\d+);/g, (_, dec) => {
					const cp = parseInt(dec, 10);
					return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' ';
				});
			return this.formatText(text);
		} catch (e) {
			console.error(e)
			return ''
		}
	}
};

export default emailUtils;
