#!/usr/bin/env node
// 解析官方 TSM 全量扫描的落盘数据（TradeSkillMaster_AppHelper.lua -> TradeSkillMaster_AppHelperDB.fullScan）。
//
// 用法:
//   node tools/decode-tsm-fullscan.js "<路径>\WTF\Account\<账号>\SavedVariables\TradeSkillMaster_AppHelper.lua"
//   node tools/decode-tsm-fullscan.js <base64字符串>
//   选项: --out <文件>  把解码后的明文写入文件（一行一条扫描）
//
// 编码链路（TSM Encoder: BASE64 + NONE）:
//   plainText --zlib 压缩(C_EncodingUtil.CompressString)--> --Base64--> 落盘字符串
// 明文结构:
//   第 1 行: startTime,gameVersion,region,realm,faction,character
//   之后每行: itemString,buyout[,buyout...]  quantity>1 时写作 buyoutxquantity
//   行间用 "\n"，字段用 ","，同价合并后按 buyout 升序

const fs = require('node:fs');
const zlib = require('node:zlib');

function decode(payload) {
	const buf = Buffer.from(payload, 'base64');
	try {
		return zlib.inflateSync(buf).toString('utf8');
	} catch {
		return zlib.inflateRawSync(buf).toString('utf8');
	}
}

function extractEntries(source) {
	if (!source.includes('[') && !source.includes('\n')) {
		return [{ scanTime: null, data: source.trim() }];
	}
	const start = source.indexOf('["fullScan"]');
	if (start < 0) {
		// 文件里可能只贴了裸 base64
		const trimmed = source.trim();
		if (/^[A-Za-z0-9+/=\s]+$/.test(trimmed)) {
			return [{ scanTime: null, data: trimmed.replace(/\s+/g, '') }];
		}
		return [];
	}
	// 从 `["fullScan"] = {` 开始做花括号配平，取出 fullScan 整段（SV 里所有键都是 0 缩进，不能靠缩进切分）
	const braceStart = source.indexOf('{', start);
	if (braceStart < 0) {
		return [];
	}
	let depth = 0;
	let braceEnd = -1;
	for (let i = braceStart; i < source.length; i++) {
		if (source[i] === '{') {
			depth++;
		} else if (source[i] === '}') {
			depth--;
			if (depth === 0) {
				braceEnd = i + 1;
				break;
			}
		}
	}
	if (braceEnd < 0) {
		return [];
	}
	const section = source.slice(braceStart, braceEnd);
	const entries = [];
	for (const block of section.matchAll(/\{([^{}]*)\}/g)) {
		const body = block[1];
		const dataMatch = body.match(/\["data"\]\s*=\s*"([^"]+)"/);
		if (!dataMatch) continue;
		const timeMatch = body.match(/\["scanTime"\]\s*=\s*(\d+)/);
		entries.push({ scanTime: timeMatch ? Number(timeMatch[1]) : null, data: dataMatch[1] });
	}
	return entries;
}

function summarize(index, entry, plainText) {
	const lines = plainText.split('\n');
	const header = lines[0] || '';
	const itemLines = lines.slice(1).filter((line) => line !== '');
	const headerFields = header.split(',');
	console.log(`\n[${index}] scanTime=${entry.scanTime ?? '?'} encoded=${entry.data.length}B plain=${plainText.length}B items=${itemLines.length}`);
	console.log(`  header: ${header}`);
	if (headerFields.length >= 6) {
		console.log(`  -> startTime=${headerFields[0]} gameVersion=${headerFields[1]} region=${headerFields[2]} realm=${headerFields[3]} faction=${headerFields[4]} character=${headerFields.slice(5).join(',')}`);
	}
	for (const line of itemLines.slice(0, 3)) {
		console.log(`  item: ${line}`);
	}
	if (itemLines.length > 3) {
		console.log(`  ... ${itemLines.length - 3} more item lines`);
	}
}

function main() {
	const args = process.argv.slice(2);
	const outIndex = args.indexOf('--out');
	const outPath = outIndex >= 0 ? args[outIndex + 1] : null;
	const input = outIndex >= 0 ? args.filter((_, i) => i !== outIndex && i !== outIndex + 1)[0] : args[0];
	if (!input) {
		console.error('Usage: node tools/decode-tsm-fullscan.js <SavedVariables.lua|base64> [--out plain.txt]');
		process.exit(64);
	}
	const source = fs.existsSync(input) ? fs.readFileSync(input, 'utf8') : input;
	const entries = extractEntries(source);
	if (entries.length === 0) {
		console.error('No fullScan entries found. Check the file path, or that TradeSkillMaster_AppHelper is installed/enabled so TSM persists fullScan data.');
		process.exit(65);
	}
	const texts = [];
	entries.forEach((entry, i) => {
		let plainText;
		try {
			plainText = decode(entry.data);
		} catch (e) {
			console.error(`[${i + 1}] decode failed: ${e.message}`);
			return;
		}
		texts.push(plainText);
		summarize(i + 1, entry, plainText);
	});
	if (outPath && texts.length > 0) {
		fs.writeFileSync(outPath, texts.join('\n\n'), 'utf8');
		console.log(`\nWrote ${texts.length} decoded scan(s) to ${outPath}`);
	}
}

main();
