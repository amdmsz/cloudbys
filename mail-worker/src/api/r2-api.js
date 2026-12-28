import r2Service from '../service/r2-service';
import app from '../hono/hono';
import objSecUtils from '../utils/obj-sec-utils';

app.get('/oss/*', async (c) => {
	const rawKey = c.req.path.split('/oss/')[1] || '';
	const key = objSecUtils.normalizeKey(rawKey);
	if (!objSecUtils.isSafePublicObjectKey(key)) {
		return new Response('Not Found', { status: 404 });
	}
	const obj = await r2Service.getObj(c, key);
	if (!obj || !obj.body) {
		return new Response('Not Found', { status: 404 });
	}
	const rawType = obj.httpMetadata?.contentType || obj.headers?.get?.('Content-Type') || 'application/octet-stream';
	const rawDisp = obj.httpMetadata?.contentDisposition || obj.headers?.get?.('Content-Disposition') || '';
	const rawCache = obj.httpMetadata?.cacheControl || obj.headers?.get?.('Cache-Control') || '';
	return new Response(obj.body, {
		headers: objSecUtils.buildSafeObjectHeaders(key, rawType, rawDisp, rawCache)
	});
});


