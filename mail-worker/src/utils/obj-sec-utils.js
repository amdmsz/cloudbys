const SAFE_PUBLIC_KEY_RE = /^(?:attachments|static)\/[A-Za-z0-9._/+-]+$/;
const SAFE_INLINE_IMAGE_MIMES = new Set([
	'image/png',
	'image/jpeg',
	'image/gif',
	'image/webp',
	'image/avif',
	'image/bmp',
	'image/x-icon',
	'image/vnd.microsoft.icon'
]);
const SAFE_INLINE_IMAGE_EXTS = new Set([
	'', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.bmp', '.ico'
]);
const DANGEROUS_EXTS = new Set([
	'.html', '.htm', '.xhtml', '.shtml', '.svg', '.svgz', '.xml', '.xsl', '.xslt',
	'.js', '.mjs', '.cjs', '.swf', '.mht', '.mhtml', '.hta'
]);

const encoder = new TextEncoder();

const objSecUtils = {
	normalizeKey(rawKey) {
		if (!rawKey || typeof rawKey !== 'string') return '';
		let key = rawKey.trim().replace(/^\/+/, '');
		try {
			key = decodeURIComponent(key);
		} catch (_) {
			return '';
		}
		return key.replace(/^\/+/, '');
	},

	isSafePublicObjectKey(rawKey) {
		const key = this.normalizeKey(rawKey);
		if (!key || key.length > 256) return false;
		if (key.includes('..') || key.includes('\\') || key.includes(':') || key.includes('\0')) {
			return false;
		}
		return SAFE_PUBLIC_KEY_RE.test(key);
	},

	getLowerExt(nameOrKey) {
		if (!nameOrKey || typeof nameOrKey !== 'string') return '';
		const base = nameOrKey.split('/').pop() || '';
		const idx = base.lastIndexOf('.');
		return idx >= 0 ? base.slice(idx).toLowerCase() : '';
	},

	sanitizeFilename(rawDisp, fallbackKey) {
		let fname = '';
		if (typeof rawDisp === 'string') {
			const m = rawDisp.match(/filename\*?=(?:UTF-8'')?["']?([^"';\r\n]+)["']?/i);
			if (m && m[1]) fname = m[1];
		}
		if (!fname && typeof fallbackKey === 'string') {
			fname = fallbackKey.split('/').pop() || 'download.bin';
		}
		fname = (fname || 'download.bin').replace(/["\\\r\n;]/g, '_').slice(0, 128);
		return fname || 'download.bin';
	},

	buildSafeObjectHeaders(key, rawContentType, rawDisposition, rawCacheControl) {
		const normKey = this.normalizeKey(key);
		const baseMime = String(rawContentType || 'application/octet-stream').split(';')[0].trim().toLowerCase();
		const fname = this.sanitizeFilename(rawDisposition, normKey);
		const keyExt = this.getLowerExt(normKey);
		const fnExt = this.getLowerExt(fname);
		const isStaticBgSvg = normKey.startsWith('static/background/') && (baseMime === 'image/svg+xml' || keyExt === '.svg' || normKey.endsWith('.svg+xml'));

		const canInlineImage =
			!DANGEROUS_EXTS.has(keyExt) &&
			!DANGEROUS_EXTS.has(fnExt) &&
			SAFE_INLINE_IMAGE_MIMES.has(baseMime) &&
			SAFE_INLINE_IMAGE_EXTS.has(keyExt);

		const headers = new Headers();
		headers.set('X-Content-Type-Options', 'nosniff');
		headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
		headers.set('X-Frame-Options', 'DENY');

		if (canInlineImage) {
			headers.set('Content-Type', baseMime);
			headers.set('Content-Disposition', `inline; filename="${fname}"`);
		} else if (isStaticBgSvg) {
			headers.set('Content-Type', 'image/svg+xml');
			headers.set('Content-Disposition', `inline; filename="${fname}"`);
		} else {
			headers.set('Content-Type', 'application/octet-stream');
			headers.set('Content-Disposition', `attachment; filename="${fname}"`);
		}

		if (rawCacheControl && typeof rawCacheControl === 'string') {
			headers.set('Cache-Control', rawCacheControl);
		}
		return headers;
	},

	sanitizeWriteMetadata(key, mimeType, filename, preferInline = false) {
		const headers = this.buildSafeObjectHeaders(
			key,
			mimeType,
			`${preferInline ? 'inline' : 'attachment'}; filename="${filename || ''}"`,
			preferInline ? 'max-age=259200' : undefined
		);
		const meta = {
			contentType: headers.get('Content-Type') || 'application/octet-stream',
			contentDisposition: headers.get('Content-Disposition') || 'attachment'
		};
		if (preferInline && meta.contentDisposition.startsWith('inline')) {
			meta.cacheControl = 'max-age=259200';
		}
		return meta;
	},

	async timingSafeEqualStr(a, b) {
		if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || b.length === 0) {
			return false;
		}
		const [ha, hb] = await Promise.all([
			crypto.subtle.digest('SHA-256', encoder.encode(a)),
			crypto.subtle.digest('SHA-256', encoder.encode(b))
		]);
		if (typeof crypto.subtle.timingSafeEqual === 'function') {
			return a.length === b.length && crypto.subtle.timingSafeEqual(ha, hb);
		}
		const ua = new Uint8Array(ha);
		const ub = new Uint8Array(hb);
		let diff = a.length ^ b.length;
		for (let i = 0; i < ua.length; i++) diff |= ua[i] ^ ub[i];
		return diff === 0;
	},

	isSafeS3Endpoint(rawEndpoint) {
		if (!rawEndpoint) return true;
		if (typeof rawEndpoint !== 'string') return false;
		const normalized = /^https?:\/\//i.test(rawEndpoint.trim()) ? rawEndpoint.trim() : `https://${rawEndpoint.trim()}`;
		let parsed;
		try {
			parsed = new URL(normalized);
		} catch (_) {
			return false;
		}
		if (parsed.protocol !== 'https:') return false;
		const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
		if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) {
			return false;
		}
		if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(':')) {
			return false;
		}
		const blockedSuffixes = ['byesu.com', 'byesu.net', 'byesu.si', 'byesu.ru', 'aveve.xyz'];
		if (blockedSuffixes.some(s => host === s || host.endsWith('.' + s))) {
			return false;
		}
		return true;
	}
};

export default objSecUtils;
