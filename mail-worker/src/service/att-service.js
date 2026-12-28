import orm from '../entity/orm';
import { att } from '../entity/att';
import { and, eq, isNull, inArray, desc } from 'drizzle-orm';
import r2Service from './r2-service';
import constant from '../const/constant';
import fileUtils from '../utils/file-utils';
import { attConst } from '../const/entity-const';
import { v4 as uuidv4 } from 'uuid';
import domainUtils from '../utils/domain-uitls';
import settingService from "./setting-service";
import objSecUtils from '../utils/obj-sec-utils';

const attService = {

	async addAtt(c, attachments) {

		for (let attachment of attachments) {

			const metadate = objSecUtils.sanitizeWriteMetadata(
				attachment.key,
				attachment.mimeType,
				attachment.filename,
				Boolean(attachment.contentId)
			);

			await r2Service.putObj(c, attachment.key, attachment.content, metadate);

		}

		await orm(c).insert(att).values(attachments).run();
	},

	list(c, params, userId) {
		const { emailId } = params;

		return orm(c).select().from(att).where(
			and(
				eq(att.emailId, emailId),
				eq(att.userId, userId),
				eq(att.type, attConst.type.ATT),
				isNull(att.contentId)
			)
		).all();
	},

	async toImageUrlHtml(c, content, userId = 0) {

		if (!content) {
			return { imageDataList: [], html: '' };
		}

		const { r2Domain } = await settingService.query(c);
		const ossDomain = domainUtils.toOssDomain(r2Domain);

		let imageDataList = [];

		const rewrittenRes = new HTMLRewriter().on('img', {
			async element(img) {
				//邮件正文base64图片转cid附件
				const src = img.getAttribute('src');
				if (src && src.startsWith('data:image')) {
					const file = fileUtils.base64ToFile(src);
					const buff = await file.arrayBuffer();
					const cid = uuidv4().replace(/-/g, '');
					const key = constant.ATTACHMENT_PREFIX + await fileUtils.getBuffHash(buff) + fileUtils.getExtFileName(file.name);

					img.setAttribute('src', 'cid:' + cid);

					const attData = {};
					attData.key = key;
					attData.filename = file.name;
					attData.mimeType = file.type;
					attData.size = file.size;
					attData.buff = buff;
					attData.content = fileUtils.base64ToDataStr(src);
					attData.contentId = cid;

					imageDataList.push(attData);
				}

				//邮件正文站内图片转cid附件
				if (src && ((ossDomain && src.startsWith(ossDomain)) || src.startsWith('attachments/'))) {

					const cid = uuidv4().replace(/-/g, '')
					img.setAttribute('src', 'cid:' + cid);

					const attData = {};

					if (ossDomain && src.startsWith(ossDomain)) {
						attData.key = src.replace(ossDomain + '/','');
					}

					if (src.startsWith('attachments/')) {
						attData.key = src;
					}

					attData.contentId = cid;
					attData.type = attConst.type.EMBED;
					imageDataList.push(attData);

				}

				const hasInlineWidth = img.hasAttribute('width');
				const style = img.getAttribute('style') || '';
				const hasStyleWidth = /(^|\s)width\s*:\s*[^;]+/.test(style);

				if (!hasInlineWidth && !hasStyleWidth) {
					const newStyle = (style ? style.trim().replace(/;$/, '') + '; ' : '') + 'max-width: 100%;';
					img.setAttribute('style', newStyle);
				}
			}
		}).transform(new Response(String(content), { headers: { 'content-type': 'text/html; charset=utf-8' } }));

		const rewrittenHtml = await rewrittenRes.text();

		//查询已有内嵌url图片信息（严格限定当前用户归属，防跨租户附件引用 IDOR）
		const keys = [...new Set(imageDataList.filter(item => !item.content).map(item => item.key))];
		const dbImageList  = await this.selectOneByKeys(c, keys, userId);

		//设置给当前附件
		await Promise.all(imageDataList.map(async image => {
			if (image.content) {
				return;
			}

			const dbImage = dbImageList.find(dbImage => image.key === dbImage.key);
			if (!dbImage) {
				return;
			}

			image.size = dbImage.size;
			image.filename = dbImage.filename;
			image.mimeType = dbImage.mimeType;
			image.contentType = dbImage.mimeType;

			const obj = await r2Service.getObj(c, image.key);
			if (!obj) {
				return;
			}

			image.content = obj instanceof ArrayBuffer ? obj : await obj.arrayBuffer();
		}))

		imageDataList = imageDataList.filter(image => image.content);

		return { imageDataList, html: rewrittenHtml };
	},

	async saveSendAtt(c, attList, userId, accountId, emailId) {

		const attDataList = [];

		for (let att of attList) {
			att.buff = fileUtils.base64ToUint8Array(att.content);
			att.key = constant.ATTACHMENT_PREFIX + await fileUtils.getBuffHash(att.buff) + fileUtils.getExtFileName(att.filename);
			const attData = { userId, accountId, emailId };
			attData.key = att.key;
			attData.size = att.buff.length;
			attData.filename = att.filename;
			attData.mimeType = att.type;
			attData.type = attConst.type.ATT;
			attDataList.push(attData);
		}

		await orm(c).insert(att).values(attDataList).run();

		for (let att of attList) {
			await r2Service.putObj(
				c,
				att.key,
				att.buff,
				objSecUtils.sanitizeWriteMetadata(att.key, att.type, att.filename, false)
			);
		}

	},

	async saveArticleAtt(c, attDataList, userId, accountId, emailId) {

		for (let attData of attDataList) {
			attData.userId = userId;
			attData.emailId = emailId;
			attData.accountId = accountId;
			attData.type = attConst.type.EMBED;
			if (!attData.buff) {
				continue;
			}
			await r2Service.putObj(
				c,
				attData.key,
				attData.buff,
				objSecUtils.sanitizeWriteMetadata(attData.key, attData.mimeType, attData.filename, true)
			);
			delete attData.buff;
		}

		await orm(c).insert(att).values(attDataList).run();

	},

	async removeByUserIds(c, userIds) {
		await this.removeAttByField(c, 'user_id', userIds);
	},

	async removeByEmailIds(c, emailIds) {
		await this.removeAttByField(c, 'email_id', emailIds);
	},

	selectByEmailIds(c, emailIds) {
		return orm(c).select().from(att).where(
			and(
				inArray(att.emailId, emailIds),
				eq(att.type, attConst.type.ATT)
			))
			.all();
	},

	async removeAttByField(c, fieldName, fieldValues) {

		const sqlList = [];

		fieldValues.forEach(value => {

			sqlList.push(

				c.env.db.prepare(
					`SELECT a.key, a.att_id
						FROM attachments a
							   JOIN (SELECT key
									 FROM attachments
									 GROUP BY key
									 HAVING COUNT (*) = 1) t
									ON a.key = t.key
						WHERE a.${fieldName} = ?;`
					).bind(value)
			)

			sqlList.push(c.env.db.prepare(`DELETE FROM attachments WHERE ${fieldName} = ?`).bind(value))

		});

		const attListResult = await c.env.db.batch(sqlList);

		const delKeyList = attListResult.flatMap(r => r.results ? r.results.map(row => row.key) : []);

		if (delKeyList.length > 0) {
			await this.batchDelete(c, delKeyList);
		}

	},

	async batchDelete(c, keys) {
		if (!keys.length) return;

		const BATCH_SIZE = 1000;

		for (let i = 0; i < keys.length; i += BATCH_SIZE) {
			const batch = keys.slice(i, i + BATCH_SIZE);
			await r2Service.delete(c, batch);
		}

	},

	async removeByAccountId(c, accountId) {
		await this.removeAttByField(c, "account_id", [accountId])
	},

	selectOneByKeys(c, keys, userId = 0) {
		if (!keys || keys.length === 0) {
			return []
		}
		const cond = userId > 0 ? and(inArray(att.key, keys), eq(att.userId, userId)) : inArray(att.key, keys);
		return orm(c).select().from(att).where(cond).orderBy(desc(att.attId)).groupBy(att.key).all();
	}
};

export default attService;
