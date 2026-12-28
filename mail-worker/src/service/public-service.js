import BizError from '../error/biz-error';
import orm from '../entity/orm';
import { v4 as uuidv4 } from 'uuid';
import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import saltHashUtils from '../utils/crypto-utils';
import cryptoUtils from '../utils/crypto-utils';
import emailUtils from '../utils/email-utils';
import roleService from './role-service';
import verifyUtils from '../utils/verify-utils';
import { t } from '../i18n/i18n';
import reqUtils from '../utils/req-utils';
import dayjs from 'dayjs';
import { isDel, roleConst } from '../const/entity-const';
import email from '../entity/email';
import userService from './user-service';
import KvConst from '../const/kv-const';
import objSecUtils from '../utils/obj-sec-utils';

const publicService = {

	async emailList(c, params) {

		let { toEmail, content, subject, sendName, sendEmail, timeSort, num, size, type , isDel: delFilter } = params || {};

		if (!toEmail || typeof toEmail !== 'string' || !verifyUtils.isEmail(toEmail.trim())) {
			throw new BizError(t('notEmail'), 400);
		}
		toEmail = toEmail.trim();
		if (c.env.admin && toEmail.toLowerCase() === String(c.env.admin).toLowerCase()) {
			throw new BizError(t('unauthorized'), 403);
		}

		const query = orm(c).select({
				emailId: email.emailId,
				sendEmail: email.sendEmail,
				sendName: email.name,
				subject: email.subject,
				toEmail: email.toEmail,
				toName: email.toName,
				type: email.type,
				createTime: email.createTime,
				content: email.content,
				text: email.text,
				isDel: email.isDel,
		}).from(email)

		size = Math.min(50, Math.max(1, Number(size) || 20));
		num = Math.max(1, Number(num) || 1);
		const offset = (num - 1) * size;

		let conditions = [
			sql`${email.toEmail} COLLATE NOCASE = ${toEmail}`
		];

		if (sendEmail && typeof sendEmail === 'string') {
			conditions.push(sql`${email.sendEmail} COLLATE NOCASE LIKE ${sendEmail}`)
		}

		if (sendName && typeof sendName === 'string') {
			conditions.push(sql`${email.name} COLLATE NOCASE LIKE ${sendName}`)
		}

		if (subject && typeof subject === 'string') {
			conditions.push(sql`${email.subject} COLLATE NOCASE LIKE ${subject}`)
		}

		if (content && typeof content === 'string') {
			conditions.push(sql`${email.content} COLLATE NOCASE LIKE ${content}`)
		}

		if (type || type === 0) {
			conditions.push(eq(email.type, Number(type)))
		}

		if (delFilter || delFilter === 0) {
			conditions.push(eq(email.isDel, Number(delFilter)))
		}

		if (c.env.admin) {
			conditions.push(ne(email.toEmail, c.env.admin));
		}

		query.where(and(...conditions));

		if (timeSort === 'asc') {
			query.orderBy(asc(email.emailId));
		} else {
			query.orderBy(desc(email.emailId));
		}

		return query.limit(size).offset(offset);

	},

	async addUser(c, params) {
		const { list } = params || {};

		if (!Array.isArray(list) || list.length === 0) return;
		if (list.length > 50) {
			throw new BizError(t('unauthorized'), 400);
		}

		const domainList = Array.isArray(c.env.domain) ? c.env.domain : JSON.parse(c.env.domain || '[]');

		for (const emailRow of list) {
			if (!emailRow || !verifyUtils.isEmail(emailRow.email)) {
				throw new BizError(t('notEmail'));
			}

			if (!domainList.includes(emailUtils.getDomain(emailRow.email))) {
				throw new BizError(t('notEmailDomain'));
			}

			const { salt, hash } = await saltHashUtils.hashPassword(
				emailRow.password || cryptoUtils.genRandomPwd(16)
			);

			emailRow.salt = salt;
			emailRow.hash = hash;
		}


		const activeIp = String(reqUtils.getIp(c) || '');
		const { os, browser, device } = reqUtils.getUserAgent(c);
		const activeTime = dayjs().format('YYYY-MM-DD HH:mm:ss');

		const defRole = await roleService.selectDefaultRole(c);
		if (!defRole) {
			throw new BizError(t('roleNotExist'));
		}
		const defaultRoleId = defRole.roleId;

		const userList = [];

		for (const emailRow of list) {
			const addr = emailRow.email.trim();
			const { hash, salt } = emailRow;

			// Strictly force default ordinary role (ignore any caller-supplied roleName!) and bind parameters!
			userList.push(
				c.env.db
					.prepare(
						`INSERT INTO user (email, password, salt, type, os, browser, active_ip, create_ip, device, active_time, create_time)
						 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
					)
					.bind(addr, hash, salt, defaultRoleId, os || '', browser || '', activeIp, activeIp, device || '', activeTime, activeTime)
			);
			userList.push(
				c.env.db
					.prepare(`INSERT INTO account (email, name, user_id) VALUES (?, ?, 0)`)
					.bind(addr, emailUtils.getName(addr))
			);
		}

		userList.push(c.env.db.prepare(`UPDATE account SET user_id = (SELECT user_id FROM user WHERE user.email = account.email) WHERE user_id = 0;`))

		try {
			await c.env.db.batch(userList);
		} catch (e) {
			if (e?.message?.includes('SQLITE_CONSTRAINT')) {
				throw new BizError(t('emailExistDatabase'));
			}
			throw new BizError('操作失败', 500);
		}

	},

	async genToken(c, params) {

		await this.verifyUser(c, params)

		const uuid = uuidv4();

		await c.env.kv.put(KvConst.PUBLIC_KEY, uuid);

		return {token: uuid}
	},

	async verifyUser(c, params) {

		const { email: inputEmail, password } = params || {};
		if (!inputEmail || !password || typeof inputEmail !== 'string' || typeof password !== 'string') {
			throw new BizError(t('IncorrectPwd'), 401);
		}

		const userRow = await userService.selectByEmailIncludeDel(c, inputEmail);
		const isAdmin = Boolean(c.env.admin) && await objSecUtils.timingSafeEqualStr(inputEmail.toLowerCase(), String(c.env.admin).toLowerCase());

		const salt = userRow?.salt || 'AAAAAAAAAAAAAAAAAAAAAA==';
		const stored = userRow?.password || 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
		const pwdOk = await cryptoUtils.verifyPassword(password, salt, stored);

		if (!isAdmin || !userRow || userRow.isDel === isDel.DELETE || !pwdOk) {
			throw new BizError(t('IncorrectPwd'), 401);
		}
	}

}

export default publicService
