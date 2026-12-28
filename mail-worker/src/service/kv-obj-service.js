import objSecUtils from '../utils/obj-sec-utils';

const kvObjService = {

	async putObj(c, key, content, metadata) {
		await c.env.kv.put(key, content, { metadata: metadata });
	},

	async deleteObj(c, keys) {

		if (typeof keys === 'string') {
			keys = [keys];
		}

		if (keys.length === 0) {
			return;
		}

		await Promise.all(keys.map( key => c.env.kv.delete(key)));
	},

	async getObj(c, key) {
		const normKey = objSecUtils.normalizeKey(key);
		if (!objSecUtils.isSafePublicObjectKey(normKey)) {
			return null;
		}
		const obj = await c.env.kv.getWithMetadata(normKey, { type: "arrayBuffer"});
		if (!obj.value) {
			return null;
		}

		return new Response(obj.value, {
			headers: objSecUtils.buildSafeObjectHeaders(
				normKey,
				obj.metadata?.contentType,
				obj.metadata?.contentDisposition,
				obj.metadata?.cacheControl
			)
		});
	},

	async toObjResp(c, key) {
		return await this.getObj(c, key);
	}

};

export default kvObjService;
