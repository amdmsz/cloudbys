const verifyUtils = {
	isEmail(str) {
		return typeof str === 'string' && str.length <= 128 && /^[a-zA-Z0-9._%+-]+@([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(str);
	},
	isDomain(str) {
		return typeof str === 'string' && str.length <= 128 && /^(?!:\/\/)([a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}$/.test(str);
	}
}

export default verifyUtils
