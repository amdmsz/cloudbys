import settingService from './setting-service';
import domainUtils from '../utils/domain-uitls';
import { settingConst } from '../const/entity-const';
import objSecUtils from '../utils/obj-sec-utils';

function encodeRfc3986(str) {
	return encodeURIComponent(str).replace(/[!'()*]/g, ch => '%' + ch.charCodeAt(0).toString(16).toUpperCase());
}

function encodeS3Key(key) {
	return String(key).split('/').map(encodeRfc3986).join('/');
}

function buildS3Url(rawEndpoint, bucket, key, forcePath, queryParams = null) {
	const url = new URL(rawEndpoint);
	const basePath = url.pathname.replace(/\/+$/, '');
	const cleanKey = key ? String(key).replace(/^\/+/, '') : '';
	const encodedKey = cleanKey ? encodeS3Key(cleanKey) : '';
	if (forcePath) {
		url.pathname = `${basePath}/${encodeRfc3986(bucket)}${encodedKey ? '/' + encodedKey : ''}`;
	} else {
		url.hostname = `${bucket}.${url.hostname}`;
		url.pathname = `${basePath}${encodedKey ? '/' + encodedKey : '/'}`;
	}
	url.search = '';
	if (queryParams) {
		const sp = new URLSearchParams();
		for (const [k, v] of Object.entries(queryParams)) {
			sp.set(k, v);
		}
		url.search = sp.toString();
	}
	return url;
}

async function toUint8Array(body) {
	if (body == null) return new Uint8Array(0);
	if (body instanceof Uint8Array) return body;
	if (body instanceof ArrayBuffer) return new Uint8Array(body);
	if (ArrayBuffer.isView(body)) return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
	if (typeof body === 'string') return new TextEncoder().encode(body);
	return new Uint8Array(await new Response(body).arrayBuffer());
}

function toHex(buf) {
	return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(bytes) {
	return toHex(await crypto.subtle.digest('SHA-256', bytes));
}

async function hmacSha256(keyData, message) {
	const rawKey = typeof keyData === 'string' ? new TextEncoder().encode(keyData) : keyData;
	const cryptoKey = await crypto.subtle.importKey(
		'raw',
		rawKey,
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, new TextEncoder().encode(message)));
}

function escapeXml(str) {
	return String(str)
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

async function signedS3Fetch(cfg, method, key, queryParams = null, bodyBytes = new Uint8Array(0), extraHeaders = {}) {
	const rawEndpoint = domainUtils.toOssDomain(cfg.endpoint);
	if (!objSecUtils.isSafeS3Endpoint(rawEndpoint)) {
		throw new Error('Blocked unsafe S3 endpoint');
	}
	const forcePath = cfg.forcePathStyle === settingConst.forcePathStyle.OPEN;
	const url = buildS3Url(rawEndpoint, cfg.bucket, key, forcePath, queryParams);
	const region = (cfg.region || 'auto').trim() || 'auto';
	const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, '');
	const dateStamp = amzDate.slice(0, 8);
	const payloadHash = await sha256Hex(bodyBytes);

	const signHeaderMap = {
		host: url.host,
		'x-amz-content-sha256': payloadHash,
		'x-amz-date': amzDate
	};
	const fetchHeaders = new Headers();
	fetchHeaders.set('x-amz-content-sha256', payloadHash);
	fetchHeaders.set('x-amz-date', amzDate);

	for (const [k, v] of Object.entries(extraHeaders)) {
		if (v !== undefined && v !== null && v !== '') {
			const lk = k.toLowerCase();
			const trimmed = String(v).trim();
			fetchHeaders.set(k, trimmed);
			if (lk === 'content-type' || lk === 'content-md5' || lk === 'cache-control' || lk === 'content-disposition' || lk.startsWith('x-amz-')) {
				signHeaderMap[lk] = trimmed.replace(/\s+/g, ' ');
			}
		}
	}

	const sortedHeaderKeys = Object.keys(signHeaderMap).sort();
	const canonicalHeaders = sortedHeaderKeys.map(k => `${k}:${signHeaderMap[k]}\n`).join('');
	const signedHeaders = sortedHeaderKeys.join(';');

	const canonicalQuery = Array.from(url.searchParams.entries())
		.map(([k, v]) => [encodeRfc3986(k), encodeRfc3986(v)])
		.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])))
		.map(([k, v]) => `${k}=${v}`)
		.join('&');

	const canonicalRequest = [
		method,
		url.pathname,
		canonicalQuery,
		canonicalHeaders,
		signedHeaders,
		payloadHash
	].join('\n');

	const credentialScope = `${dateStamp}/${region}/s3/aws4_request`;
	const canonicalRequestHash = await sha256Hex(new TextEncoder().encode(canonicalRequest));
	const stringToSign = [
		'AWS4-HMAC-SHA256',
		amzDate,
		credentialScope,
		canonicalRequestHash
	].join('\n');

	const kDate = await hmacSha256(`AWS4${cfg.s3SecretKey || ''}`, dateStamp);
	const kRegion = await hmacSha256(kDate, region);
	const kService = await hmacSha256(kRegion, 's3');
	const kSigning = await hmacSha256(kService, 'aws4_request');
	const signature = toHex(await hmacSha256(kSigning, stringToSign));

	fetchHeaders.set(
		'Authorization',
		`AWS4-HMAC-SHA256 Credential=${cfg.s3AccessKey || ''}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
	);

	return fetch(url.toString(), {
		method,
		headers: fetchHeaders,
		body: method === 'GET' || method === 'HEAD' ? undefined : bodyBytes
	});
}

const s3Service = {

	async putObj(c, key, content, metadata = {}) {
		const cfg = await settingService.query(c);
		const bodyBytes = await toUint8Array(content);
		const headers = {};
		if (metadata.cacheControl) headers['Cache-Control'] = metadata.cacheControl;
		if (metadata.contentDisposition) headers['Content-Disposition'] = metadata.contentDisposition;
		if (metadata.contentType) headers['Content-Type'] = metadata.contentType;

		const res = await signedS3Fetch(cfg, 'PUT', key, null, bodyBytes, headers);
		if (!res.ok) {
			throw new Error(`S3 putObj failed with HTTP ${res.status}`);
		}
	},

	async deleteObj(c, keys) {
		if (typeof keys === 'string') {
			keys = [keys];
		}
		if (!keys || keys.length === 0) {
			return;
		}
		const cfg = await settingService.query(c);
		const xmlBody = `<?xml version="1.0" encoding="UTF-8"?><Delete><Quiet>true</Quiet>${keys.map(k => `<Object><Key>${escapeXml(k)}</Key></Object>`).join('')}</Delete>`;
		const bodyBytes = new TextEncoder().encode(xmlBody);
		const hashBuffer = await crypto.subtle.digest('MD5', bodyBytes);
		const hashArray = new Uint8Array(hashBuffer);
		let bin = '';
		for (let i = 0; i < hashArray.length; i++) {
			bin += String.fromCharCode(hashArray[i]);
		}
		const contentMD5 = btoa(bin);

		const res = await signedS3Fetch(cfg, 'POST', '', { delete: '' }, bodyBytes, {
			'Content-Type': 'application/xml',
			'Content-MD5': contentMD5
		});
		if (!res.ok) {
			throw new Error(`S3 deleteObj failed with HTTP ${res.status}`);
		}
	},

	async getObj(c, key) {
		const normKey = objSecUtils.normalizeKey(key);
		if (!objSecUtils.isSafePublicObjectKey(normKey)) {
			return null;
		}
		const cfg = await settingService.query(c);
		const rawEndpoint = domainUtils.toOssDomain(cfg.endpoint);
		if (!objSecUtils.isSafeS3Endpoint(rawEndpoint)) {
			return null;
		}
		const res = await signedS3Fetch(cfg, 'GET', normKey);
		if (res.status === 404) {
			return null;
		}
		if (!res.ok) {
			throw new Error(`S3 getObj failed with HTTP ${res.status}`);
		}

		return new Response(res.body, {
			headers: objSecUtils.buildSafeObjectHeaders(
				normKey,
				res.headers.get('content-type'),
				res.headers.get('content-disposition'),
				res.headers.get('cache-control')
			)
		});
	}
};

export default s3Service;
